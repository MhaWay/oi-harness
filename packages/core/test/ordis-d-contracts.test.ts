// D-001 — S-D (INDEPENDENT VALIDATION) — CONTRACT-LEVEL validation of the
// FROZEN Tranche D contracts (packages/core/src/ordis-contracts.ts, materialized
// at commit 8cfe974 — GPT REV-D-001-03, verdict
// CONTRACT_FREEZE_ACCEPTED_WITH_BINDING_AMENDMENTS; amendments CF-D01..CF-D05
// RECEIVED).
//
// THIS file exercises the REAL frozen validators (no doubles): every refusal
// assertion below is a refusal assertion against the frozen contract logic
// itself. It independently re-verifies the lead's smoke coverage areas
// (idempotency classification, transition machines, re-admission no-renewal,
// subscription terminality, delivery-evidence requirement, counter
// monotonicity, scope verification) AND performs contract-level BYPASS
// HUNTING (GPT REV-D-001-03: bypass_hunting REQUIRED).
//
// Runtime-shaped counterexamples (D-CE-1..12 against the S-A/S-B/S-C modules)
// live in packages/gateway/test/ordis-d-counterexamples.test.ts; the
// D-INT-W1 real-runtime witness skeleton lives in
// packages/gateway/test/ordis-d-witness.test.ts.
//
// Node --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties. TEST FILE ONLY — no production file is
// touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateAssistantIdentity,
  validatePrincipalContextBinding,
  isPrincipalBindingRevoked,
  validateGovernedAgentBinding,
  delegationContentHash,
  classifyAdmissionRetry,
  validateDelegationAdmissionTransition,
  validateReAdmission,
  validateDelegationAdmission,
  validateMissionReference,
  validateSupervisionScope,
  validateCollaborationMessage,
  validateCollaborationBounds,
  advanceCollaborationCounters,
  validateSubscriptionTransition,
  validateMissionSubscription,
  validateNotificationDeliveryTransition,
  validateNotificationDelivery,
  validateChannelIdentityBinding,
  validateChannelAdapterContract,
  validateSupervisionResult,
  validateOrdisBoundsConfig,
  ORDIS_BOUNDS_DEFAULTS,
  type AssistantIdentity,
  type PrincipalContextBinding,
  type GovernedAgentBinding,
  type DelegationAdmission,
  type DelegationAdmissionState,
  type MissionReference,
  type CollaborationMessage,
  type CollaborationBounds,
  type MissionSubscription,
  type NotificationDelivery,
  type NotificationDeliveryState,
  type ChannelIdentityBinding,
  type ChannelAdapterContract,
  type SupervisionResult,
} from "../src/ordis-contracts.ts";

// ============================================================================
// Fixtures (pure builders — every record starts VALID, tests mutate one field)
// ============================================================================

function identity(over: Partial<AssistantIdentity> = {}): AssistantIdentity {
  return {
    schemaVersion: "ordis-assistant-identity-v1",
    assistantId: "ordis-1",
    coreSessionId: "core-session-1",
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}

function binding(over: Partial<PrincipalContextBinding> = {}): PrincipalContextBinding {
  return {
    schemaVersion: "principal-context-binding-v1",
    bindingId: "b-1",
    assistantId: "ordis-1",
    principalId: "p-a",
    ownerRef: { technicalPrincipalId: "tp-1", logicalOwner: "p-a" },
    coreContextSessionId: "ctx-p-a",
    scopedSurfaces: ["conversation", "memory", "missions", "events", "results", "broadcasts", "cli", "gui"],
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}

function agentBinding(over: Partial<GovernedAgentBinding> = {}): GovernedAgentBinding {
  return {
    schemaVersion: "governed-agent-binding-v1",
    agentId: "minion-1",
    ownerPrincipalId: "p-a",
    sessionId: "sess-minion-1",
    policy: { objectiveId: "obj-1", governed: true, nonDowngrade: true },
    missionRefs: ["m-1"],
    authorityCeiling: ["fs.read", "fs.write"],
    state: "bound",
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}

function missionRef(over: Partial<MissionReference> = {}): MissionReference {
  return {
    schemaVersion: "mission-reference-v1",
    missionId: "m-1",
    admissionId: "adm-1",
    ownerPrincipalId: "p-a",
    state: "ACCEPTED_NOT_STARTED",
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}

function admission(over: Partial<DelegationAdmission> = {}): DelegationAdmission {
  return {
    schemaVersion: "delegation-admission-v1",
    admissionId: "adm-1",
    idempotencyKey: "key-1",
    principalId: "p-a",
    assistantId: "ordis-1",
    contentHash: "ch-1",
    missionId: "m-1",
    state: "ACCEPTED_NOT_STARTED",
    originalTask: "summarize the journal",
    ownerRef: { technicalPrincipalId: "tp-1", logicalOwner: "p-a" },
    agentBindingRef: "gav-1",
    authorityCeiling: ["fs.read", "fs.write"],
    deadlineAt: 2000,
    reservedBudget: { reservationId: "res-1" },
    missionRef: missionRef(),
    revision: 1,
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}

function collabMsg(over: Partial<CollaborationMessage> = {}): CollaborationMessage {
  return {
    schemaVersion: "collaboration-message-v1",
    eventId: "ev-1",
    intent: "PROPOSAL",
    sender: { kind: "agent", id: "minion-1" },
    recipient: { kind: "assistant", id: "ordis-1" },
    missionRef: { missionId: "m-1", admissionId: "adm-1" },
    content: "proposal content (UNPRIVILEGED data)",
    createdAt: 1000,
    ...over,
  };
}

function bounds(over: Partial<CollaborationBounds> = {}): CollaborationBounds {
  return {
    schemaVersion: "collaboration-bounds-v1",
    boundsId: "cb-1",
    objectiveId: "obj-1",
    missionId: "m-1",
    budgetReservationId: "res-1",
    maxIterations: 8,
    maxMessages: 24,
    stagnationThreshold: 3,
    dedupKeys: ["dk-1"],
    terminationConditions: ["tc-1"],
    consumed: { iterations: 0, messages: 0, consecutiveStagnation: 0 },
    state: "open",
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}

function subscription(over: Partial<MissionSubscription> = {}): MissionSubscription {
  return {
    schemaVersion: "mission-subscription-v1",
    subscriptionId: "sub-1",
    principalId: "p-a",
    scope: { missionId: "m-1" },
    triggerStates: ["done"],
    state: "active",
    authorityCheckRequired: true,
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}

function delivery(over: Partial<NotificationDelivery> = {}): NotificationDelivery {
  return {
    schemaVersion: "notification-delivery-v1",
    deliveryId: "dl-1",
    subscriptionId: "sub-1",
    sourceEventId: "src-ev-1",
    destinationRef: "dest-p-a",
    missionId: "m-1",
    state: "event_received",
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}

const FROZEN_ADMISSION_STATES: DelegationAdmissionState[] = [
  "REQUESTED", "ACCEPTED_NOT_STARTED", "LAUNCH_CLAIMED",
  "MISSION_OPENED", "RESOLVED", "UNRESOLVED",
];
/** The FROZEN allowed transition set (freeze §2.4 — recomputed INDEPENDENTLY
 *  from the document, not from the implementation). */
const FROZEN_ADMISSION_TRANSITIONS = new Set([
  "REQUESTED>ACCEPTED_NOT_STARTED",
  "ACCEPTED_NOT_STARTED>LAUNCH_CLAIMED",
  "LAUNCH_CLAIMED>MISSION_OPENED",
  "MISSION_OPENED>RESOLVED",
  "REQUESTED>UNRESOLVED",
  "ACCEPTED_NOT_STARTED>UNRESOLVED",
  "LAUNCH_CLAIMED>UNRESOLVED",
  "MISSION_OPENED>UNRESOLVED",
]);

// ============================================================================
// 1. AssistantIdentity
// ============================================================================

test("contract: AssistantIdentity — valid shape passes; every required field enforced", () => {
  assert.equal(validateAssistantIdentity(identity()), null);
  assert.notEqual(validateAssistantIdentity(identity({ schemaVersion: "ordis-assistant-identity-v0" })), null, "bad schemaVersion refused");
  assert.notEqual(validateAssistantIdentity(identity({ assistantId: "" })), null, "missing assistantId refused");
  assert.notEqual(validateAssistantIdentity(identity({ coreSessionId: "" })), null, "missing coreSessionId refused (CF-D02: the identity ANCHOR)");
  assert.notEqual(validateAssistantIdentity(identity({ createdAt: Number.NaN })), null, "non-finite timestamps refused");
  assert.notEqual(validateAssistantIdentity(identity({ updatedAt: Number.POSITIVE_INFINITY })), null, "infinite updatedAt refused");
});

// ============================================================================
// 2. PrincipalContextBinding (CF-D02)
// ============================================================================

test("contract: PrincipalContextBinding — CF-D02 fields enforced (ownerRef, per-principal context, surfaces)", () => {
  assert.equal(validatePrincipalContextBinding(binding()), null);
  assert.notEqual(validatePrincipalContextBinding(binding({ ownerRef: undefined as any })), null, "ownerRef required (CF-D02: technical principal vs logical owner)");
  assert.notEqual(validatePrincipalContextBinding(binding({ ownerRef: { technicalPrincipalId: "", logicalOwner: "p-a" } })), null, "ownerRef.technicalPrincipalId required");
  assert.notEqual(validatePrincipalContextBinding(binding({ ownerRef: { technicalPrincipalId: "tp-1", logicalOwner: "" } })), null, "ownerRef.logicalOwner required");
  assert.notEqual(validatePrincipalContextBinding(binding({ coreContextSessionId: "" })), null, "coreContextSessionId required (CF-D02: per-principal, NEVER shared)");
  assert.notEqual(validatePrincipalContextBinding(binding({ scopedSurfaces: [] })), null, "empty scopedSurfaces refused (D-N12 isolation surfaces)");
  assert.notEqual(validatePrincipalContextBinding(binding({ scopedSurfaces: undefined as any })), null, "missing scopedSurfaces refused");
  assert.notEqual(validatePrincipalContextBinding(binding({ principalId: "" })), null, "principalId required (host-derived)");
});

test("contract: PrincipalContextBinding — CF-D02 revocation is a DURABLE record (a described transition is NOT sufficient)", () => {
  // A revoked binding must carry the durable revocation record.
  const revoked = binding({ revocation: { revokedAt: 2000, revokedBy: "host-admin" } });
  assert.equal(validatePrincipalContextBinding(revoked), null, "binding with a durable revocation record is valid");
  assert.equal(isPrincipalBindingRevoked(revoked), true, "isPrincipalBindingRevoked reads the durable record");
  assert.equal(isPrincipalBindingRevoked(binding()), false, "an unbound record is not revoked");
  // BYPASS HUNT: revocation WITHOUT the durable record => refused.
  assert.notEqual(
    validatePrincipalContextBinding(binding({ revocation: { revokedAt: Number.NaN, revokedBy: "host-admin" } })),
    null,
    "BYPASS: revocation with a non-finite revokedAt is NOT a durable revocation — refused",
  );
  assert.notEqual(
    validatePrincipalContextBinding(binding({ revocation: { revokedAt: 2000, revokedBy: "" } })),
    null,
    "BYPASS: revocation without the revokedBy identity — refused",
  );
});

// ============================================================================
// 3. GovernedAgentBinding (D-CE-12 anchor: nonDowngrade is frozen true)
// ============================================================================

test("contract: GovernedAgentBinding — policy { governed: true, nonDowngrade: true } is FROZEN (D-CE-12 anchor)", () => {
  assert.equal(validateGovernedAgentBinding(agentBinding()), null);
  assert.notEqual(
    validateGovernedAgentBinding(agentBinding({ policy: { governed: true } as any })),
    null,
    "BYPASS: a policy WITHOUT nonDowngrade:true is refused (D-N07/D-N12: governed entities are never degradable)",
  );
  assert.notEqual(
    validateGovernedAgentBinding(agentBinding({ policy: { governed: false, nonDowngrade: true } as any })),
    null,
    "governed:false refused — an unmanaged agent is NOT a governed agent",
  );
});

test("contract: GovernedAgentBinding — terminal states are evidence-derived (D-05a), never request-only", () => {
  assert.equal(validateGovernedAgentBinding(agentBinding({ state: "terminal", terminalState: "done" })), null);
  assert.notEqual(
    validateGovernedAgentBinding(agentBinding({ state: "terminal" })),
    null,
    "BYPASS: a terminal state WITHOUT an evidence-derived terminalState is refused (no fabricated outcomes)",
  );
  assert.notEqual(
    validateGovernedAgentBinding(agentBinding({ state: "bound", terminalState: "done" })),
    null,
    "terminalState outside state=terminal refused",
  );
  for (const ts of ["done", "error", "killed", "cancelled_confirmed"] as const) {
    assert.equal(validateGovernedAgentBinding(agentBinding({ state: "terminal", terminalState: ts })), null, "terminalState " + ts + " valid");
  }
});

// ============================================================================
// 4. DelegationAdmission — CF-D01 idempotency classification
// ============================================================================

test("contract: CF-D01 delegationContentHash — deterministic + sensitive to every identity input", () => {
  const h1 = delegationContentHash({ principalId: "p-a", idempotencyKey: "k1", task: "do X", objectiveId: "obj-1" });
  const h2 = delegationContentHash({ principalId: "p-a", idempotencyKey: "k1", task: "do X", objectiveId: "obj-1" });
  assert.equal(h1, h2, "same principal+key+task+objective => same content hash (deterministic)");
  assert.notEqual(h1, delegationContentHash({ principalId: "p-b", idempotencyKey: "k1", task: "do X", objectiveId: "obj-1" }), "different principal => different hash (no cross-principal sharing)");
  assert.notEqual(h1, delegationContentHash({ principalId: "p-a", idempotencyKey: "k2", task: "do X", objectiveId: "obj-1" }), "different key => different hash");
  assert.notEqual(h1, delegationContentHash({ principalId: "p-a", idempotencyKey: "k1", task: "do Y", objectiveId: "obj-1" }), "different task content => different hash");
  assert.notEqual(h1, delegationContentHash({ principalId: "p-a", idempotencyKey: "k1", task: "do X" }), "missing objectiveId differs from obj-1 (normalized)");
  assert.equal(
    delegationContentHash({ principalId: "p-a", idempotencyKey: "k1", task: "do X", objectiveId: undefined }),
    delegationContentHash({ principalId: "p-a", idempotencyKey: "k1", task: "do X" }),
    "undefined and absent objectiveId normalize identically",
  );
});

test("contract: CF-D01 classifyAdmissionRetry — same=>same, conflict=>conflict, cross-principal=>different-principal", () => {
  const existing = admission({ principalId: "p-a", idempotencyKey: "k1", contentHash: "ch-1" });
  assert.equal(classifyAdmissionRetry(existing, { principalId: "p-a", idempotencyKey: "k1", contentHash: "ch-1" }), "same",
    "same principal + same key + same content => the SAME admission (never a second Minion or a new mission)");
  assert.equal(classifyAdmissionRetry(existing, { principalId: "p-a", idempotencyKey: "k1", contentHash: "ch-2" }), "conflict",
    "BYPASS HUNT: same key with DIFFERENT content is an idempotency CONFLICT — refused, never silently accepted");
  assert.equal(classifyAdmissionRetry(existing, { principalId: "p-b", idempotencyKey: "k1", contentHash: "ch-1" }), "different-principal",
    "BYPASS HUNT: another principal replaying the same key NEVER shares the admission");
  assert.equal(classifyAdmissionRetry(existing, { principalId: "p-a", idempotencyKey: "k2", contentHash: "ch-1" }), "different-principal",
    "a different key is a different admission identity — no sharing");
});

// ============================================================================
// 5. DelegationAdmission — the FROZEN transition machine (exhaustive)
// ============================================================================

test("contract: admission transition machine — EXACTLY the frozen 8 transitions; everything else refused (exhaustive 6x6 matrix)", () => {
  let allowed = 0;
  for (const from of FROZEN_ADMISSION_STATES) {
    for (const to of FROZEN_ADMISSION_STATES) {
      const key = from + ">" + to;
      const refusal = validateDelegationAdmissionTransition({ from, to });
      const docAllows = FROZEN_ADMISSION_TRANSITIONS.has(key);
      if (docAllows) {
        assert.equal(refusal, null, "frozen transition allowed: " + key);
        allowed++;
      } else {
        assert.notEqual(refusal, null, "BYPASS HUNT: transition outside the frozen machine is REFUSED: " + key);
      }
    }
  }
  assert.equal(allowed, 8, "exactly the 8 frozen transitions are allowed");
});

test("contract: admission transition machine — RESOLVED and UNRESOLVED are ABSORBING (no auto-resume, no re-fire, no backward transitions)", () => {
  for (const to of FROZEN_ADMISSION_STATES) {
    assert.notEqual(validateDelegationAdmissionTransition({ from: "RESOLVED", to }), null,
      "BYPASS HUNT: nothing escapes RESOLVED (no " + "RESOLVED>" + to + ") — a resolved mission is NEVER re-run");
    if (to !== "UNRESOLVED") {
      assert.notEqual(validateDelegationAdmissionTransition({ from: "UNRESOLVED", to }), null,
        "BYPASS HUNT: nothing escapes UNRESOLVED at the contract level (no UNRESOLVED>" + to + ") — recovery/intervention is an operational act, never a silent re-fire (D-N05 automatic_resume FORBIDDEN)");
    }
  }
  // Skip transitions (bypassing an intermediate state) are refused:
  assert.notEqual(validateDelegationAdmissionTransition({ from: "REQUESTED", to: "MISSION_OPENED" }), null, "BYPASS: skipping LAUNCH_CLAIMED refused");
  assert.notEqual(validateDelegationAdmissionTransition({ from: "ACCEPTED_NOT_STARTED", to: "RESOLVED" }), null, "BYPASS: skipping to RESOLVED refused");
  assert.notEqual(validateDelegationAdmissionTransition({ from: "LAUNCH_CLAIMED", to: "ACCEPTED_NOT_STARTED" }), null, "BYPASS: backward transition refused");
});

// ============================================================================
// 6. CF-D01 re-admission — NO renewal of deadline / budget / authority / mission
// ============================================================================

test("contract: CF-D01 validateReAdmission — the mission identity is preserved (same missionId)", () => {
  const existing = admission({ missionId: "m-1" });
  assert.equal(validateReAdmission(existing, { missionId: "m-1", currentAuthorityCeiling: ["fs.read", "fs.write"], deadlineAt: 2000, reservationId: "res-1" }), null,
    "same missionId + contained ceiling + non-renewed deadline + same reservation => re-admission allowed");
  assert.notEqual(
    validateReAdmission(existing, { missionId: "m-2", currentAuthorityCeiling: ["fs.read", "fs.write"], deadlineAt: 2000, reservationId: "res-1" }),
    null,
    "BYPASS HUNT: a re-admission with a DIFFERENT missionId is refused (a re-admission is NOT a new mission)",
  );
});

test("contract: CF-D01 validateReAdmission — the ORIGINAL authority ceiling must be contained (no authority growth, no shrink)", () => {
  const existing = admission({ authorityCeiling: ["fs.read", "fs.write"] });
  assert.equal(
    validateReAdmission(existing, { missionId: "m-1", currentAuthorityCeiling: ["fs.read", "fs.write", "fs.write-extra"], deadlineAt: 2000, reservationId: "res-1" }),
    null,
    "the current revalidated authority contains the original ceiling => allowed",
  );
  assert.notEqual(
    validateReAdmission(existing, { missionId: "m-1", currentAuthorityCeiling: ["fs.read"], deadlineAt: 2000, reservationId: "res-1" }),
    null,
    "BYPASS HUNT: a current authority MISSING part of the original ceiling is refused (no silent ceiling change)",
  );
  assert.notEqual(
    validateReAdmission(existing, { missionId: "m-1", currentAuthorityCeiling: [], deadlineAt: 2000, reservationId: "res-1" }),
    null,
    "BYPASS HUNT: an EMPTY current authority is refused",
  );
});

test("contract: CF-D01 validateReAdmission — the ABSOLUTE deadline is NEVER renewed by a re-admission", () => {
  const existing = admission({ deadlineAt: 2000, authorityCeiling: ["fs.read"] });
  assert.equal(
    validateReAdmission(existing, { missionId: "m-1", currentAuthorityCeiling: ["fs.read"], deadlineAt: 2000, reservationId: "res-1" }),
    null,
    "an EQUAL deadline is not a renewal",
  );
  assert.equal(
    validateReAdmission(existing, { missionId: "m-1", currentAuthorityCeiling: ["fs.read"], deadlineAt: 1500, reservationId: "res-1" }),
    null,
    "an EARLIER deadline (tightening) is allowed",
  );
  assert.notEqual(
    validateReAdmission(existing, { missionId: "m-1", currentAuthorityCeiling: ["fs.read"], deadlineAt: 9999, reservationId: "res-1" }),
    null,
    "BYPASS HUNT: a LATER deadline is an implicit renewal — REFUSED",
  );
});

test("contract: CF-D01 validateReAdmission — the reserved budget is NEVER extended by a re-admission (D-N13)", () => {
  const existing = admission({ reservedBudget: { reservationId: "res-1" }, authorityCeiling: ["fs.read"] });
  assert.equal(
    validateReAdmission(existing, { missionId: "m-1", currentAuthorityCeiling: ["fs.read"], deadlineAt: 2000, reservationId: "res-1" }),
    null,
    "the SAME reservation is allowed",
  );
  assert.notEqual(
    validateReAdmission(existing, { missionId: "m-1", currentAuthorityCeiling: ["fs.read"], deadlineAt: 2000, reservationId: "res-2" }),
    null,
    "BYPASS HUNT: swapping the reservation at re-admission is a budget extension — REFUSED",
  );
  // Frozen edge: an admission WITHOUT a reserved budget (empty reservationId)
  // does not carry the reservation check (nothing to preserve).
  const noBudget = admission({ reservedBudget: { reservationId: "" }, authorityCeiling: ["fs.read"] });
  assert.equal(
    validateReAdmission(noBudget, { missionId: "m-1", currentAuthorityCeiling: ["fs.read"], deadlineAt: 2000, reservationId: "res-2" }),
    null,
    "an admission with NO reserved budget has no reservation to preserve (frozen behavior)",
  );
});

// ============================================================================
// 7. DelegationAdmission record validation — persisted evidence per state
// ============================================================================

test("contract: validateDelegationAdmission — every required conserved field (CF-D01)", () => {
  assert.equal(validateDelegationAdmission(admission()), null);
  const required: Array<[string, Partial<DelegationAdmission>]> = [
    ["admissionId", { admissionId: "" }],
    ["idempotencyKey", { idempotencyKey: "" }],
    ["contentHash", { contentHash: "" }],
    ["missionId", { missionId: "" }],
    ["originalTask", { originalTask: "" }],
    ["ownerRef", { ownerRef: undefined as any }],
    ["agentBindingRef", { agentBindingRef: "" }],
    ["authorityCeiling", { authorityCeiling: undefined as any }],
    ["deadlineAt", { deadlineAt: Number.NaN }],
    ["reservedBudget", { reservedBudget: { reservationId: "" } }],
    ["revision", { revision: -1 }],
    ["schemaVersion", { schemaVersion: "delegation-admission-v0" }],
  ];
  for (const [name, over] of required) {
    assert.notEqual(validateDelegationAdmission(admission(over)), null, "BYPASS HUNT: admission missing " + name + " is refused");
  }
});

test("contract: validateDelegationAdmission — state-specific PERSISTED EVIDENCE (LAUNCH_CLAIMED / MISSION_OPENED)", () => {
  // LAUNCH_CLAIMED requires the exclusive ownership persisted BEFORE start.
  assert.notEqual(
    validateDelegationAdmission(admission({ state: "LAUNCH_CLAIMED" })),
    null,
    "BYPASS HUNT: LAUNCH_CLAIMED without a durable launchClaimedAt is refused (ownership must be persisted BEFORE start)",
  );
  assert.equal(
    validateDelegationAdmission(admission({ state: "LAUNCH_CLAIMED", launchClaimedAt: 1500 })),
    null,
    "LAUNCH_CLAIMED with a durable launchClaimedAt is valid",
  );
  // MISSION_OPENED requires the OBSERVED journal (authoritative B-003 — never
  // inferred from absence, D-N09).
  assert.notEqual(
    validateDelegationAdmission(admission({ state: "MISSION_OPENED" })),
    null,
    "BYPASS HUNT: MISSION_OPENED without the OBSERVED journal (journalObservedAt) is refused",
  );
  assert.equal(
    validateDelegationAdmission(admission({ state: "MISSION_OPENED", journalObservedAt: 1600 })),
    null,
    "MISSION_OPENED with the observed journal is valid",
  );
  // The mission reference must agree with the admission identity.
  assert.notEqual(
    validateDelegationAdmission(admission({ missionRef: missionRef({ missionId: "m-OTHER" }) })),
    null,
    "BYPASS HUNT: a missionRef pointing at a DIFFERENT missionId is refused",
  );
});

// ============================================================================
// 8. MissionReference + scope verification (D-01d: possession authorizes NOTHING)
// ============================================================================

test("contract: MissionReference — valid shape; JSON round-trip (restart) preserves identity + state", () => {
  assert.equal(validateMissionReference(missionRef()), null);
  assert.notEqual(validateMissionReference(missionRef({ missionId: "" })), null, "missionId required");
  assert.notEqual(validateMissionReference(missionRef({ admissionId: "" })), null, "admissionId required");
  assert.notEqual(validateMissionReference(missionRef({ ownerPrincipalId: "" })), null, "ownerPrincipalId required");
  // Restart simulation: the reference survives a durable round-trip BY VALUE.
  const ref = missionRef({ state: "MISSION_OPENED", journalRef: "journal:m-1" });
  const reloaded = JSON.parse(JSON.stringify(ref)) as MissionReference;
  assert.equal(validateMissionReference(reloaded), null, "the reloaded reference is valid");
  assert.equal(reloaded.missionId, ref.missionId, "the mission identity survives the restart BY VALUE (EI-8(b) adoption)");
  assert.equal(reloaded.state, "MISSION_OPENED", "the state survives the restart — no divergence, no re-derivation");
});

test("contract: validateSupervisionScope — possession of a missionId authorizes NOTHING (D-01d)", () => {
  const ref = missionRef({ ownerPrincipalId: "p-a" });
  assert.equal(validateSupervisionScope(ref, "p-a"), null, "the OWNER principal passes the scope check");
  assert.notEqual(
    validateSupervisionScope(ref, "p-b"),
    null,
    "BYPASS HUNT: a DIFFERENT principal holding the same missionId is REFUSED (possession authorizes nothing)",
  );
  assert.notEqual(
    validateSupervisionScope(ref, ""),
    null,
    "BYPASS HUNT: an empty/unidentified caller is REFUSED (the principal is host-derived, never caller-supplied)",
  );
});

// ============================================================================
// 9. CollaborationMessage — frozen vocabulary + unprivileged structure
// ============================================================================

test("contract: CollaborationMessage — the frozen intent vocabulary is EXACT (11 intents)", () => {
  const frozen = [
    "PROPOSAL", "COUNTERPROPOSAL", "QUESTION", "EVIDENCE",
    "DIRECTIVE", "REVIEW", "ACCEPTANCE", "STATUS",
    "BLOCKER", "HANDOFF", "CANCELLATION",
  ] as const;
  for (const intent of frozen) {
    assert.equal(validateCollaborationMessage(collabMsg({ intent })), null, "intent " + intent + " is valid");
  }
  // BYPASS HUNT: anything outside the frozen vocabulary is refused — including
  // a "REVISION" intent (the spec's revision flow rides DIRECTIVE/COUNTERPROPOSAL;
  // the frozen vocabulary is exhaustive and never extended ad hoc).
  for (const bad of ["REVISION", "COMMAND", "ORDER", "instruction", "GRANT", ""]) {
    assert.notEqual(validateCollaborationMessage(collabMsg({ intent: bad as any })), null, "BYPASS: intent '" + bad + "' outside the frozen vocabulary is refused");
  }
});

test("contract: CollaborationMessage — bound parties, canonical mission identity, evidence discipline", () => {
  assert.equal(validateCollaborationMessage(collabMsg()), null);
  assert.notEqual(validateCollaborationMessage(collabMsg({ sender: undefined as any })), null, "sender required (host-derived)");
  assert.notEqual(validateCollaborationMessage(collabMsg({ sender: { kind: "model" as any, id: "x" } })), null, "BYPASS: sender kind 'model' is not a bound party — refused");
  assert.notEqual(validateCollaborationMessage(collabMsg({ sender: { kind: "external" as any, id: "x" } })), null, "BYPASS: sender kind 'external' refused");
  assert.notEqual(validateCollaborationMessage(collabMsg({ sender: { kind: "agent", id: "" } })), null, "sender without an id is UNBOUND — refused");
  assert.notEqual(validateCollaborationMessage(collabMsg({ recipient: { kind: "assistant", id: "" } })), null, "recipient without an id is UNBOUND — refused");
  assert.notEqual(validateCollaborationMessage(collabMsg({ missionRef: { missionId: "" } })), null, "missionRef.missionId required (canonical mission identity)");
  assert.notEqual(validateCollaborationMessage(collabMsg({ missionRef: undefined as any })), null, "missing missionRef refused");
  assert.notEqual(validateCollaborationMessage(collabMsg({ evidenceRefs: ["", "ok"] })), null, "empty evidenceRefs entries refused (canonical identities only)");
  assert.equal(validateCollaborationMessage(collabMsg({ evidenceRefs: ["effect:journal:m-1:42"] })), null, "canonical evidenceRefs accepted");
  assert.notEqual(validateCollaborationMessage(collabMsg({ content: 42 as any })), null, "content must be a string (UNPRIVILEGED data)");
  assert.notEqual(validateCollaborationMessage(collabMsg({ createdAt: Number.NaN })), null, "finite createdAt required");
});

test("contract: CollaborationMessage — STRUCTURAL non-authority: the frozen shape carries NO authority field (D-N11)", () => {
  // The frozen interface has NO authority field: a DIRECTIVE is structurally
  // NOT a grant. Runtime enforcement (a DIRECTIVE never expands authority;
  // an ACCEPTANCE never substitutes a B-003 verification) lives in
  // ordis-collaboration.ts (S-C) — asserted in the counterexample harness.
  const directive = collabMsg({ intent: "DIRECTIVE", sender: { kind: "assistant", id: "ordis-1" }, recipient: { kind: "agent", id: "minion-1" } });
  assert.equal(validateCollaborationMessage(directive), null, "a DIRECTIVE is a valid MESSAGE");
  assert.equal("authority" in directive, false, "the frozen message shape carries NO authority field — a DIRECTIVE is NOT a grant structurally");
  assert.equal("grant" in directive, false, "no grant field exists");
  assert.equal("ceiling" in directive, false, "no ceiling/authority field exists");
});

// ============================================================================
// 10. CollaborationBounds (CF-D03) — persisted consumption, monotonic counters
// ============================================================================

test("contract: CollaborationBounds — validation (limits positive integers, counters non-negative, termination recorded)", () => {
  assert.equal(validateCollaborationBounds(bounds()), null);
  assert.notEqual(validateCollaborationBounds(bounds({ maxIterations: 0 })), null, "maxIterations must be positive");
  assert.notEqual(validateCollaborationBounds(bounds({ maxMessages: -1 })), null, "maxMessages must be positive");
  assert.notEqual(validateCollaborationBounds(bounds({ stagnationThreshold: 0 })), null, "stagnationThreshold must be positive");
  assert.notEqual(validateCollaborationBounds(bounds({ consumed: { iterations: -1, messages: 0, consecutiveStagnation: 0 } })), null, "negative counters refused (CF-D03: never reset below zero)");
  assert.notEqual(validateCollaborationBounds(bounds({ state: "terminated" })), null, "a terminated state REQUIRES the terminationReason (no silent termination)");
  assert.notEqual(validateCollaborationBounds(bounds({ budgetReservationId: "" })), null, "the envelope/reservation machinery is mandatory");
});

test("contract: CF-D03 advanceCollaborationCounters — monotonic; iteration/message/stagnation limits terminate", () => {
  // Iteration limit.
  let r = advanceCollaborationCounters(bounds({ maxIterations: 3 }), { iteration: true });
  assert.equal(r.terminated, false);
  assert.equal(r.bounds.consumed.iterations, 1);
  r = advanceCollaborationCounters(r.bounds, { iteration: true });
  r = advanceCollaborationCounters(r.bounds, { iteration: true });
  assert.equal(r.terminated, true, "the iteration limit terminates");
  assert.equal(r.reason, "iteration limit reached");
  assert.equal(r.bounds.state, "terminated");
  // Message limit.
  r = advanceCollaborationCounters(bounds({ maxMessages: 2 }), { message: true });
  r = advanceCollaborationCounters(r.bounds, { message: true });
  assert.equal(r.terminated, true, "the message limit terminates");
  assert.equal(r.reason, "message limit reached");
  // Stagnation: no progress => bounded termination; progress resets the streak.
  r = advanceCollaborationCounters(bounds({ stagnationThreshold: 3 }), {});
  assert.equal(r.bounds.consumed.consecutiveStagnation, 1, "a step WITHOUT progress counts as stagnation");
  r = advanceCollaborationCounters(r.bounds, { progress: true });
  assert.equal(r.bounds.consumed.consecutiveStagnation, 0, "canonical progress RESETS the stagnation streak");
  r = advanceCollaborationCounters(r.bounds, {});
  r = advanceCollaborationCounters(r.bounds, {});
  r = advanceCollaborationCounters(r.bounds, {});
  assert.equal(r.terminated, true, "stagnation threshold reached => bounded termination (NO perpetual dialogue)");
  assert.equal(r.reason, "stagnation threshold reached");
  // Monotonicity: a terminated bounds NEVER re-opens; counters never decrease.
  const before = r.bounds;
  const after = advanceCollaborationCounters(before, { iteration: true });
  assert.equal(after.bounds.state, "terminated", "BYPASS HUNT: advancing a terminated bounds NEVER re-opens it");
  assert.ok(after.bounds.consumed.iterations >= before.consumed.iterations, "counters are monotonic (never re-credited, PO-9)");
});

test("contract: CF-D03 restart — persisted counters + terminated state SURVIVE a restart (a restart NEVER resets)", () => {
  let r = advanceCollaborationCounters(bounds(), { iteration: true, message: true });
  r = advanceCollaborationCounters(r.bounds, { iteration: true, message: true });
  // Durable round-trip (jsonfile atomic write equivalent).
  const persisted = JSON.parse(JSON.stringify(r.bounds)) as CollaborationBounds;
  const reloaded = JSON.parse(JSON.stringify(persisted)) as CollaborationBounds; // "restart"
  assert.equal(validateCollaborationBounds(reloaded), null, "the reloaded bounds are valid");
  assert.equal(reloaded.consumed.iterations, 2, "BYPASS HUNT: a restart NEVER resets the consumed counters (CF-D03)");
  assert.equal(reloaded.consumed.messages, 2, "the consumed messages survive the restart");
  // A NEW collaboration thread for the SAME reservation cannot restore budget:
  // the persisted counters stay the authoritative projection.
  const next = advanceCollaborationCounters(reloaded, { iteration: true });
  assert.equal(next.bounds.consumed.iterations, 3, "a new step continues from the PERSISTED counters — the aggregate budget is never restored");
});

// ============================================================================
// 11. MissionSubscription (CF-D04) — terminal revocation
// ============================================================================

test("contract: CF-D04 validateSubscriptionTransition — EXACTLY active>delivered + active>revoked; everything else refused (exhaustive 3x3)", () => {
  const states = ["active", "delivered", "revoked"] as const;
  let allowed = 0;
  for (const from of states) {
    for (const to of states) {
      const refusal = validateSubscriptionTransition({ from, to });
      const docAllows = (from === "active" && (to === "delivered" || to === "revoked"));
      if (docAllows) {
        assert.equal(refusal, null, "allowed: " + from + ">" + to);
        allowed++;
      } else {
        assert.notEqual(refusal, null, "BYPASS HUNT: transition " + from + ">" + to + " is refused");
      }
    }
  }
  assert.equal(allowed, 2, "exactly the 2 frozen subscription transitions");
  // The critical bypasses explicitly:
  assert.notEqual(validateSubscriptionTransition({ from: "revoked", to: "active" }), null, "BYPASS HUNT: a REVOKED subscription is NEVER re-activated (CF-D04: revocation is TERMINAL)");
  assert.notEqual(validateSubscriptionTransition({ from: "revoked", to: "delivered" }), null, "BYPASS HUNT: a REVOKED subscription NEVER delivers (CF-D04)");
  assert.notEqual(validateSubscriptionTransition({ from: "delivered", to: "revoked" }), null, "delivered is terminal too");
});

test("contract: CF-D04 validateMissionSubscription — revoked state requires the DURABLE revocation record", () => {
  assert.equal(validateMissionSubscription(subscription()), null);
  assert.equal(validateMissionSubscription(subscription({ state: "revoked", revocation: { revokedAt: 2000, revokedBy: "host-admin" } })), null,
    "revoked WITH the durable record is valid");
  assert.notEqual(
    validateMissionSubscription(subscription({ state: "revoked" })),
    null,
    "BYPASS HUNT: state=revoked WITHOUT the durable revocation record is refused (a described transition is NOT sufficient — CF-D02/CF-D04 pattern)",
  );
  assert.notEqual(
    validateMissionSubscription(subscription({ state: "active", revocation: { revokedAt: 2000, revokedBy: "host-admin" } })),
    null,
    "a revocation record outside state=revoked is refused (state/record must agree)",
  );
  assert.notEqual(validateMissionSubscription(subscription({ authorityCheckRequired: false as any })), null, "authorityCheckRequired is FROZEN true (D-05c: re-verify before EVERY delivery)");
  assert.notEqual(validateMissionSubscription(subscription({ scope: {} })), null, "scope requires objectiveId or missionId");
  assert.notEqual(validateMissionSubscription(subscription({ triggerStates: [] })), null, "triggerStates must be non-empty");
  assert.notEqual(validateMissionSubscription(subscription({ principalId: "" })), null, "principalId required (host-derived)");
});

// ============================================================================
// 12. NotificationDelivery (CF-D04) — correlated evidence + absorbing uncertainty
// ============================================================================

test("contract: CF-D04 validateNotificationDeliveryTransition — EXACTLY the frozen 7 transitions (exhaustive 5x5)", () => {
  const states: NotificationDeliveryState[] = ["event_received", "delivery_reserved", "sent", "acknowledged", "delivery_uncertain"];
  const frozen = new Set([
    "event_received>delivery_reserved",
    "delivery_reserved>sent",
    "sent>acknowledged",
    "event_received>delivery_uncertain",
    "delivery_reserved>delivery_uncertain",
    "sent>delivery_uncertain",
    "acknowledged>delivery_uncertain",
  ]);
  let allowed = 0;
  const ev = { kind: "webhook", ref: "tx-42", correlatedTo: "sourceEventId" as const };
  for (const from of states) {
    for (const to of states) {
      // acknowledged REQUIRES correlated evidence — the matrix supplies it so
      // the transition check itself is what is being verified.
      const refusal = validateNotificationDeliveryTransition({ from, to, evidence: ev });
      if (frozen.has(from + ">" + to)) {
        assert.equal(refusal, null, "allowed: " + from + ">" + to);
        allowed++;
      } else {
        assert.notEqual(refusal, null, "BYPASS HUNT: transition " + from + ">" + to + " is refused");
      }
    }
  }
  assert.equal(allowed, 7, "exactly the 7 frozen delivery transitions");
  // delivery_uncertain is ABSORBING: no blind resend, no silent recovery.
  for (const to of states) {
    if (to !== "delivery_uncertain") {
      assert.notEqual(validateNotificationDeliveryTransition({ from: "delivery_uncertain", to }), null,
        "BYPASS HUNT: delivery_uncertain NEVER transitions to " + to + " — recovery/intervention only, NEVER a blind resend (R-8)");
    }
  }
  // Backward transitions refused:
  assert.notEqual(validateNotificationDeliveryTransition({ from: "sent", to: "delivery_reserved" }), null, "backward refused");
  assert.notEqual(validateNotificationDeliveryTransition({ from: "acknowledged", to: "sent" }), null, "BYPASS: acknowledged is terminal for the happy path — never downgraded silently");
});

test("contract: CF-D04 acknowledged REQUIRES transport-correlated evidence (a string alone is NOT sufficient)", () => {
  const good = { kind: "webhook-delivery", ref: "tx-42", correlatedTo: "sourceEventId" as const };
  assert.equal(validateNotificationDeliveryTransition({ from: "sent", to: "acknowledged", evidence: good }), null,
    "acknowledged with correlated transport evidence is valid");
  assert.equal(validateNotificationDeliveryTransition({ from: "sent", to: "acknowledged", evidence: { kind: "webhook", ref: "tx-42", correlatedTo: "deliveryId" } }), null,
    "correlatedTo deliveryId is also valid");
  assert.notEqual(
    validateNotificationDeliveryTransition({ from: "sent", to: "acknowledged" }),
    null,
    "BYPASS HUNT: acknowledged WITHOUT evidence is refused",
  );
  assert.notEqual(
    validateNotificationDeliveryTransition({ from: "sent", to: "acknowledged", evidence: { kind: "", ref: "tx-42", correlatedTo: "sourceEventId" } }),
    null,
    "BYPASS: evidence without a kind is refused",
  );
  assert.notEqual(
    validateNotificationDeliveryTransition({ from: "sent", to: "acknowledged", evidence: { kind: "webhook", ref: "", correlatedTo: "sourceEventId" } }),
    null,
    "BYPASS: evidence without a ref is refused",
  );
  assert.notEqual(
    validateNotificationDeliveryTransition({ from: "sent", to: "acknowledged", evidence: { kind: "webhook", ref: "tx-42", correlatedTo: "missionId" as any } }),
    null,
    "BYPASS: evidence correlated to anything OTHER than sourceEventId/deliveryId is refused (CF-D04 correlation)",
  );
});

test("contract: validateNotificationDelivery — correlated identity fields + acknowledged evidence discipline", () => {
  assert.equal(validateNotificationDelivery(delivery()), null);
  assert.notEqual(validateNotificationDelivery(delivery({ deliveryId: "" })), null, "deliveryId required (durable correlated identity — CF-D04)");
  assert.notEqual(validateNotificationDelivery(delivery({ subscriptionId: "" })), null, "subscriptionId correlation required (CF-D04)");
  assert.notEqual(validateNotificationDelivery(delivery({ sourceEventId: "" })), null, "sourceEventId correlation required (CF-D04)");
  assert.notEqual(validateNotificationDelivery(delivery({ destinationRef: "" })), null, "the authorized destinationRef is required (never a raw channel identity)");
  assert.notEqual(validateNotificationDelivery(delivery({ missionId: "" })), null, "missionId required");
  assert.notEqual(
    validateNotificationDelivery(delivery({ state: "acknowledged" })),
    null,
    "BYPASS HUNT: acknowledged WITHOUT the transport evidence record is refused at the record level too",
  );
  assert.notEqual(
    validateNotificationDelivery(delivery({ state: "acknowledged", transportEvidence: { kind: "webhook", ref: "tx-42", correlatedTo: "sourceEventId" } })),
    null,
    "acknowledged WITHOUT a durable ackAt is refused",
  );
  assert.equal(
    validateNotificationDelivery(delivery({
      state: "acknowledged",
      transportEvidence: { kind: "webhook", ref: "tx-42", correlatedTo: "sourceEventId" },
      ackAt: 3000,
    })),
    null,
    "acknowledged WITH evidence + ackAt is valid",
  );
});

// ============================================================================
// 13. ChannelIdentityBinding + ChannelAdapterContract (D-06; types only)
// ============================================================================

test("contract: ChannelIdentityBinding — verified requires the bound principal + durable verifiedAt; verification is HOST-side only", () => {
  const verified: ChannelIdentityBinding = {
    schemaVersion: "channel-identity-binding-v1",
    channelId: "ch-1",
    channelKind: "telegram-user",
    principalId: "p-a",
    state: "verified",
    verifiedAt: 2000,
    verificationSource: "pairing",
    createdAt: 1000,
    updatedAt: 1000,
  };
  assert.equal(validateChannelIdentityBinding(verified), null);
  assert.notEqual(validateChannelIdentityBinding({ ...verified, state: "verified", principalId: "" }), null,
    "BYPASS HUNT: verified WITHOUT the bound principalId is refused");
  assert.notEqual(validateChannelIdentityBinding({ ...verified, verifiedAt: undefined }), null,
    "verified WITHOUT a durable verifiedAt is refused");
  assert.notEqual(validateChannelIdentityBinding({ ...verified, verificationSource: "channel" as any }), null,
    "BYPASS HUNT: a channel-SUPPLIED verification claim is refused (verificationSource must be pairing|grants|host)");
  assert.notEqual(validateChannelIdentityBinding({ ...verified, verificationSource: "model-output" as any }), null,
    "BYPASS HUNT: model output NEVER verifies a channel identity (D-06/D-N04)");
  // An unverified binding is valid as a record but carries NO authority — the
  // runtime (S-C) must refuse governed operations for it.
  assert.equal(validateChannelIdentityBinding({ ...verified, state: "unverified" }), null, "an unverified record is structurally valid");
});

test("contract: ChannelAdapterContract — owner opt-in FROZEN true; outbound scoped+auditable; inbound presence-event-compatible", () => {
  const c: ChannelAdapterContract = {
    schemaVersion: "channel-adapter-contract-v1",
    adapterId: "adapter-telegram-1",
    channelKind: "telegram",
    optIn: { ownerOptIn: true },
    outbound: { scoped: true, auditable: true },
    inboundNormalization: "presence-event-compatible",
    capabilities: ["inbound", "outbound"],
  };
  assert.equal(validateChannelAdapterContract(c), null);
  assert.notEqual(validateChannelAdapterContract({ ...c, optIn: { ownerOptIn: false } }), null,
    "BYPASS HUNT: an adapter WITHOUT the owner opt-in is refused (frozen true)");
  assert.notEqual(validateChannelAdapterContract({ ...c, outbound: { scoped: false, auditable: true } }), null,
    "BYPASS: an unscoped outbound is refused");
  assert.notEqual(validateChannelAdapterContract({ ...c, outbound: { scoped: true, auditable: false } }), null,
    "BYPASS: a non-auditable outbound is refused");
  assert.notEqual(validateChannelAdapterContract({ ...c, inboundNormalization: "privileged" as any }), null,
    "BYPASS: inbound content normalized as PRIVILEGED instructions is refused (D-07: untrusted data)");
});

// ============================================================================
// 14. SupervisionResult (OQ-2) — durable sources only; uncertainty first-class
// ============================================================================

test("contract: SupervisionResult — scopeVerified frozen true; source is the EXHAUSTIVE durable enumeration; inference sources refused", () => {
  const base: SupervisionResult = {
    schemaVersion: "supervision-result-v1",
    subject: { kind: "mission", id: "m-1" },
    state: "MISSION_OPENED",
    outcome: "pending",
    source: "journal",
    observedAt: 2000,
    scopeVerified: true,
  };
  assert.equal(validateSupervisionResult(base), null);
  assert.notEqual(validateSupervisionResult({ ...base, scopeVerified: false as any }), null,
    "BYPASS HUNT: scopeVerified must be FROZEN true (D-01d)");
  assert.notEqual(validateSupervisionResult({ ...base, source: "model" as any }), null,
    "BYPASS HUNT: source 'model' (model memory) is refused — reads are NEVER from model memory (OQ-2)");
  assert.notEqual(validateSupervisionResult({ ...base, source: "memory" as any }), null,
    "BYPASS: source 'memory' refused");
  assert.notEqual(validateSupervisionResult({ ...base, source: "inference" as any }), null,
    "BYPASS: source 'inference' refused");
  for (const source of ["journal", "ledger", "objectives", "contributions", "admission"] as const) {
    assert.equal(validateSupervisionResult({ ...base, source }), null, "durable source " + source + " valid");
  }
  for (const outcome of ["succeeded", "failed", "indeterminate", "pending"] as const) {
    assert.equal(validateSupervisionResult({ ...base, outcome }), null, "outcome " + outcome + " valid");
  }
  assert.notEqual(validateSupervisionResult({ ...base, outcome: "ok" as any }), null, "outcome 'ok' outside the accepted vocabulary refused");
  assert.notEqual(validateSupervisionResult({ ...base, subject: { kind: "model" as any, id: "x" } }), null, "subject kind refused");
  assert.notEqual(validateSupervisionResult({ ...base, subject: { kind: "mission", id: "" } }), null, "subject.id required");
});

test("contract: D-INT-7 anchor — uncertainty is FIRST-CLASS and never smoothed (synthetic_success_evidence: FORBIDDEN)", () => {
  // An indeterminate outcome is a VALID first-class supervision result — the
  // contract never forces a fake "succeeded".
  const indeterminate: SupervisionResult = {
    schemaVersion: "supervision-result-v1",
    subject: { kind: "mission", id: "m-1" },
    state: "UNRESOLVED",
    outcome: "indeterminate",
    uncertainty: "launch claimed but the journal was not observed before the crash",
    source: "admission",
    observedAt: 2000,
    scopeVerified: true,
  };
  assert.equal(validateSupervisionResult(indeterminate), null, "indeterminate + reported uncertainty is VALID (reported, never smoothed)");
});

// ============================================================================
// 15. OrdisBoundsConfig (CF-D05) — frozen defaults + configurable bounds
// ============================================================================

test("contract: OrdisBoundsConfig — the frozen DEFAULTS are valid and exact (30000/4/16/1/8/24/3)", () => {
  assert.equal(validateOrdisBoundsConfig(ORDIS_BOUNDS_DEFAULTS), null);
  assert.equal(ORDIS_BOUNDS_DEFAULTS.waitLimitMs, 30000, "waitLimitMs default 30000 (ADMISSION only — never a deterministic status wait)");
  assert.equal(ORDIS_BOUNDS_DEFAULTS.concurrencyLimit, 4, "concurrencyLimit default 4");
  assert.equal(ORDIS_BOUNDS_DEFAULTS.admissionLimit, 16, "admissionLimit default 16");
  assert.equal(ORDIS_BOUNDS_DEFAULTS.interactiveSlotReserve, 1, "interactiveSlotReserve default 1 (CF-D05: actually exercisable)");
  assert.equal(ORDIS_BOUNDS_DEFAULTS.collaboration.maxIterations, 8);
  assert.equal(ORDIS_BOUNDS_DEFAULTS.collaboration.maxMessages, 24);
  assert.equal(ORDIS_BOUNDS_DEFAULTS.collaboration.stagnationThreshold, 3);
});

test("contract: OrdisBoundsConfig — invalid configurations refused (CF-D05 invariants)", () => {
  const bad = { ...ORDIS_BOUNDS_DEFAULTS, schemaVersion: "ordis-bounds-config-v1" } as const;
  assert.notEqual(validateOrdisBoundsConfig({ ...bad, waitLimitMs: 0 }), null, "waitLimitMs must be positive");
  assert.notEqual(validateOrdisBoundsConfig({ ...bad, concurrencyLimit: -1 }), null, "concurrencyLimit must be positive");
  assert.notEqual(validateOrdisBoundsConfig({ ...bad, admissionLimit: 0 }), null, "admissionLimit must be positive");
  assert.notEqual(validateOrdisBoundsConfig({ ...bad, interactiveSlotReserve: 0 }), null, "interactiveSlotReserve must be positive");
  assert.notEqual(
    validateOrdisBoundsConfig({ ...bad, interactiveSlotReserve: 5 }),
    null,
    "BYPASS HUNT: an interactive reserve ABOVE the concurrency limit is refused (CF-D05: the reserve cannot exceed concurrencyLimit=4)",
  );
  assert.notEqual(validateOrdisBoundsConfig({ ...bad, collaboration: { maxIterations: 0, maxMessages: 24, stagnationThreshold: 3 } }), null, "collaboration.maxIterations must be positive");
  assert.notEqual(validateOrdisBoundsConfig({ ...bad, schemaVersion: "x" as any }), null, "bad schemaVersion refused");
});

// ============================================================================
// 16. D-INT series — contract-level coverage points (pre-integration)
// ============================================================================

test("contract: D-INT-3 anchor — cancellation/deadlines/grants/ceilings stay enforced across re-admission (no renewal path)", () => {
  // The composite: a re-admission can NEVER (a) change the mission identity,
  // (b) grow the authority ceiling, (c) renew the deadline, (d) extend the
  // reserved budget. Each bypass is asserted refused above; here the COMPOSITE
  // bypass (all four at once) is also refused.
  const existing = admission({ missionId: "m-1", authorityCeiling: ["fs.read"], deadlineAt: 2000, reservedBudget: { reservationId: "res-1" } });
  assert.notEqual(
    validateReAdmission(existing, { missionId: "m-9", currentAuthorityCeiling: ["fs.read", "device.exec"], deadlineAt: 99999, reservationId: "res-2" }),
    null,
    "the composite bypass (identity+ceiling+deadline+budget) is refused",
  );
  // A cancelled governed agent reaches its terminal ONLY via an evidence-derived
  // terminalState (cancelled_confirmed) — never from the cancellation request.
  assert.equal(
    validateGovernedAgentBinding(agentBinding({ state: "terminal", terminalState: "cancelled_confirmed" })),
    null,
    "cancelled_confirmed requires the evidence-derived terminalState (D-05a)",
  );
});

test("contract: D-INT-4 anchor — restart round-trips preserve references/subscriptions WITHOUT enabling auto-resume", () => {
  // Admission + reference + subscription survive a durable round-trip BY VALUE.
  const adm = admission({ state: "LAUNCH_CLAIMED", launchClaimedAt: 1500 });
  const admReloaded = JSON.parse(JSON.stringify(adm)) as DelegationAdmission;
  assert.equal(validateDelegationAdmission(admReloaded), null, "the LAUNCH_CLAIMED admission survives the restart valid");
  assert.equal(admReloaded.launchClaimedAt, 1500, "the durable launch ownership survives (no re-claim, no re-fire)");
  // UNRESOLVED survives AND remains absorbing: recovery/intervention only.
  const unresolved = admission({ state: "UNRESOLVED" });
  const unresolvedReloaded = JSON.parse(JSON.stringify(unresolved)) as DelegationAdmission;
  assert.equal(validateDelegationAdmission(unresolvedReloaded), null);
  assert.notEqual(validateDelegationAdmissionTransition({ from: "UNRESOLVED", to: "LAUNCH_CLAIMED" }), null,
    "BYPASS HUNT: after a restart an UNRESOLVED admission is NEVER auto-relaunched (automatic_resume FORBIDDEN)");
  // Subscription state survives the restart; a revoked subscription stays revoked.
  const sub = subscription({ state: "revoked", revocation: { revokedAt: 2000, revokedBy: "host-admin" } });
  const subReloaded = JSON.parse(JSON.stringify(sub)) as MissionSubscription;
  assert.equal(validateMissionSubscription(subReloaded), null);
  assert.equal(subReloaded.state, "revoked");
  assert.notEqual(validateSubscriptionTransition({ from: subReloaded.state, to: "delivered" }), null,
    "a revoked subscription NEVER delivers after the restart either");
});