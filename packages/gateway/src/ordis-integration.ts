// D-001 Tranche — ORDIS INTEGRATION ASSEMBLY (LEAD-owned; GPT
// REV-D-001-03: lead_integration REQUIRED; shared_contract_ownership
// LEAD_ONLY; additive_integration_seams AUTHORIZED).
//
// Assembles the Tranche D components BEHIND THE EXPLICIT D-001 OPT-IN
// (A-3 discipline: gateway.ts constructs this ONLY when the explicit
// flag is on — OFF => never constructed => bit-identical baseline):
//   - S-A stores: AssistantIdentityStore / PrincipalContextBindingStore /
//     GovernedAgentBindingStore + SupervisionProjection (scoped reads);
//   - S-B OrdisDelegation: the frozen admission state machine + CF-D01
//     idempotency, wired to the REAL governed launch seam
//     (PresenceGateway.runAdmissionLaunch — routeAct -> MissionLaunch-
//     Reservation -> durable kernel -> chat() WITH the per-invocation
//     durable hook; NO second execution path, D-02b/D-02c);
//   - S-C collaboration/channel stores + CollaborationMessageRuntime over
//     the EXISTING PresenceEventLog (NO independent broker);
//   - the CF-D03 identity port (host-derived runtime resolution).
//
// LEAD RULINGS recorded here (D-001 integration):
//  - Host-derived principals ONLY: the RPC layer feeds ctx.admin ?
//    "admin" : ctx.deviceId (the SAME derivation chat() uses — never a
//    caller-supplied string). Ordis RPC methods stay UNMAPPED in
//    SCOPE_FOR_METHOD; the gateway adds a local read tier (four READ
//    methods => "read"), so read-scoped non-admin devices reach reads
//    only — mutations remain "*" fail-closed => ADMIN-ONLY.
//  - Minion lifecycle ruling: governed delegated work runs in an
//    INDEPENDENT session (SessionsStore surface REUSE) observed through
//    the GovernedAgentBinding + the admission state machine. The
//    AgentRuntime spawn path is NOT used for governed execution: its
//    unmanaged #run loop is LEGACY ONLY / FORBIDDEN as a governed
//    execution path (D-02b/D-02c). Queue/concurrency discipline is
//    reused through S-B's bounded admission (REUSE_WITH_ADAPTER).
//  - aggregateCheck: D-001 delegations are TASK-ONLY (objective-bound
//    admissions are refused at the launch seam — PO-11 requires an
//    authoritative proposedEffects binding the DelegationRequest does
//    not carry). An unbound launch has NO objective aggregate to
//    consult at admission (the frozen wake-path discipline: "an unbound
//    launch keeps the direct chat form"); the C-F01 per-inference
//    accounting stays INSIDE the wired chat seam. aggregateCheck
//    therefore confirms {ok:true} at admission and NEVER re-credits.
//  - observeEvidence vocabulary: journal ref = "journal:<missionId>"
//    (the canonical journal identity); terminal ONLY when the fold is
//    CLOSED and deriveContributionOutcome (the FROZEN derivation)
//    yields succeeded/failed — an indeterminate/open/unreadable fold
//    NEVER fabricates an outcome.
//  - interventions: the recordIntervention sink feeds BOTH the audit
//    trail AND the unresolved inventory disclosure (S-D concern 1).

import { join } from "node:path";
import {
  deriveContributionOutcome, stableHash, ORDIS_BOUNDS_DEFAULTS,
} from "@o-harness/core";
import type {
  SessionsStore, GrantsStore, AssistantIdentity, DelegationAdmission,
  MissionReference, OrdisBoundsConfig, CollaborationParty,
  CollaborationMessage, CollaborationBounds, MissionSubscription,
  NotificationDelivery, AuthoritativeAccountingBinding,
} from "@o-harness/core";
import {
  AssistantIdentityStore, PrincipalContextBindingStore, GovernedAgentBindingStore,
} from "./ordis-identity.ts";
import type { OrdisIdentityStatus } from "./ordis-identity.ts";
import { SupervisionProjection } from "./ordis-supervision.ts";
import type { SupervisionSubjectInput } from "./ordis-supervision.ts";
import { OrdisDelegation } from "./ordis-delegation.ts";
import type {
  DelegationRequest, JournalObservation, MissionEvidence, DelegationOwnerRef, GovernedLaunchProof,
} from "./ordis-delegation.ts";
import {
  CollaborationMessageRuntime, CollaborationBoundsStore,
  MissionSubscriptionStore, NotificationDeliveryStore,
} from "./ordis-collaboration.ts";
import type {
  OrdisCollaborationIdentityPort, ResolvedCollaborationParty,
  CollaborationDeliveryPort, MissionJournalObserver,
  CurrentAuthorityVerifier, TransportObservationPort,
  TransportObservation, PredecessorOutcome,
} from "./ordis-collaboration.ts";
import { ChannelIdentityBindingStore } from "./ordis-channels.ts";
import type { PresenceGateway } from "./presence-gateway.ts";
import { derivePresenceAuthority } from "./presence-authority.ts";

type Result<T> = { ok: true; value: T } | { ok: false; reason: string };
type CollabAudit = (decision: { op: string; detail: string }) => void;

export interface OrdisIntegrationOptions {
  /** The EXPLICIT D-001 opt-in (A-3: resolved ONCE from the explicit flag;
   *  false => every mutator refuses and the gateway NEVER routes here). */
  enabled: boolean;
  /** Gateway data dir (host-derived); stores live under <dataDir>/ordis/. */
  dataDir: string;
  /** The EXISTING SessionsStore (REUSE_AS_IS — never forked). */
  sessions: SessionsStore;
  /** Structured audit sink (AuditStore-compatible). */
  audit: { note(event: string, meta?: Record<string, unknown>): void };
  /** The EXISTING GrantsStore (the ONLY authorization source, R-1). */
  grants: GrantsStore;
  /** The presence plane (eventLog/objectives/routing + the D-001 seams). */
  presence: PresenceGateway;
  /** AU-4 owner configuration (the SAME existing configuration surface). */
  ownerAuthorizations?: readonly string[];
  ownerAuthorizationsByPrincipal?: Record<string, readonly string[]>;
  principalPolicy?: readonly string[];
  ownerPrincipalId?: string;
  /** The host-configured delegation action scope (AU-4: only the owner
   *  configures; absent/empty => EMPTY ceiling => delegate REFUSES). */
  delegationRemit?: readonly string[];
  /** Provider capacity: 1 = SERIAL (CF-D05 discipline). */
  providerConcurrency?: number;
  /** CF-D05 configurable bounds (merged over ORDIS_BOUNDS_DEFAULTS). */
  bounds?: Partial<OrdisBoundsConfig>;
  /** Runtime principal resolvability (orphan rule — fail closed). */
  isPrincipalResolvable?: (principalId: string) => boolean;
  /** Test seam: clock. */
  now?: () => number;
  /** Host-provided assistant id (default "ordis"). */
  assistantId?: string;
  /** D-W05.7/D-W06: the lead's INTERNAL transport surface — the synchronous
   *  enqueue of a collaboration message / notification into the recipient's
   *  session (the gateway wires chat.queue). Absent => the delivery
   *  observation records delivered:false (NEVER smoothed). */
  deliverToSession?: (sessionId: string, text: string) => void;
}

export class OrdisIntegration {
  readonly enabled: boolean;
  readonly assistantIdDefault: string;

  #opts: OrdisIntegrationOptions;
  #ordisDir: string;
  #identityStore: AssistantIdentityStore;
  #principalBindings: PrincipalContextBindingStore;
  #agentBindings: GovernedAgentBindingStore;
  #supervision: SupervisionProjection;
  #delegation: OrdisDelegation;
  #boundsStore: CollaborationBoundsStore;
  #subscriptions: MissionSubscriptionStore;
  #deliveries: NotificationDeliveryStore;
  #collab: CollaborationMessageRuntime;
  #channelBindings: ChannelIdentityBindingStore;
  #identityStatus: OrdisIdentityStatus;
  #interventions: Array<{ admissionId: string; missionId: string; kind: string; detail: string; createdAt: number }>;
  #recovery: { loaded: number; quarantined: number };
  /** D-W06: the internal transport receipts (destinationRef => receipt) —
   *  recorded by sendNotification when the transport ACTUALLY enqueues;
   *  the observation basis for the acknowledge transition. */
  #transportReceipts: Map<string, { receipt: string; at: number }> = new Map();
  #now: () => number;

  constructor(opts: OrdisIntegrationOptions) {
    this.enabled = opts.enabled === true;
    this.assistantIdDefault = typeof opts.assistantId === "string" && opts.assistantId.trim().length > 0 ? opts.assistantId.trim() : "ordis";
    this.#opts = opts;
    this.#ordisDir = join(opts.dataDir, "ordis");
    this.#now = opts.now ?? (() => Date.now());
    this.#interventions = [];

    const auditSink = opts.audit;
    const collabAudit: CollabAudit = (d) => { try { auditSink.note("ordis.collab", d as unknown as Record<string, unknown>); } catch { /* audit never breaks the store */ } };

    // ---- S-A stores (identity + bindings + supervision) -------------------
    this.#identityStore = new AssistantIdentityStore({ dataDir: this.#ordisDir, sessions: opts.sessions, audit: auditSink, now: this.#now });
    const st = this.#identityStore.load();
    this.#identityStatus = st.status;
    this.#principalBindings = new PrincipalContextBindingStore({
      dataDir: this.#ordisDir, sessions: opts.sessions, identity: this.#identityStore,
      audit: auditSink, now: this.#now,
      ...(opts.isPrincipalResolvable ? { isPrincipalResolvable: opts.isPrincipalResolvable } : {}),
    });
    this.#agentBindings = new GovernedAgentBindingStore({
      dataDir: this.#ordisDir, sessions: opts.sessions, audit: auditSink, now: this.#now,
      ownerBindingCheck: (p) => {
        const r = this.#principalBindings.assertActive(p);
        return r.ok ? null : r.reason;
      },
    });
    this.#supervision = new SupervisionProjection({
      principalAccess: {
        checkActive: (p) => {
          const r = this.#principalBindings.assertActive(p);
          return r.ok ? null : r.reason;
        },
      },
      agents: { getAgentBinding: (id) => this.#agentBindings.getBinding(id) },
      journal: { missionState: (missionId) => opts.presence.missionEvidenceProbe(missionId) },
      admissions: { admissionForMission: (missionId) => this.#admissionRecord(missionId) },
      objectives: opts.presence.objectives,
      audit: auditSink,
      now: this.#now,
    });

    // ---- S-B governed delegation (wired to the REAL governed launch) ------
    this.#delegation = new OrdisDelegation({
      enabled: this.enabled,
      dataDir: this.#ordisDir,
      ...(st.status === "ok" && st.identity ? { assistantId: st.identity.assistantId } : {}),
      ...(opts.bounds ? { bounds: opts.bounds } : {}),
      ...(opts.providerConcurrency !== undefined ? { providerConcurrency: opts.providerConcurrency } : {}),
      audit: (kind, data) => { try { auditSink.note("ordis.delegation." + kind, data); } catch { /* noop */ } },
      resolveOwnerRef: (p) => this.#ownerRefFor(p),
      authorityCeilingFor: (p) => this.#ceilingFor(p),
      governedLaunch: (admission, o) => this.#governedLaunch(admission, o),
      observeJournal: (missionId) => this.#observeJournal(missionId),
      observeEvidence: (admission) => this.#observeEvidence(admission),
      aggregateCheck: (p, admission) => this.#aggregateCheck(p, admission),
      recordIntervention: (rec) => {
        this.#interventions.push({ admissionId: rec.admissionId, missionId: rec.missionId, kind: rec.kind, detail: rec.detail, createdAt: rec.createdAt });
        try { auditSink.note("ordis.intervention", { admissionId: rec.admissionId, missionId: rec.missionId, kind: rec.kind, detail: rec.detail }); } catch { /* noop */ }
      },
      now: this.#now,
    });
    const rec = this.#delegation.recover();
    this.#recovery = { loaded: rec.loaded, quarantined: rec.quarantined };

    // ---- S-C collaboration + channels (EXISTING event log — NO broker) ----
    // D-W05/D-W06 rewiring (lead): the v2 identity port (FULL record echo +
    // persistent assistant verification + BOTH-PARTIES scope + in-scope
    // evidence ownership + DURABLE progress derivation), the delivery port,
    // the REAL journal observer, the host-derived authority verifier and
    // the internal transport observer.
    const collabDir = join(this.#ordisDir, "collab");
    this.#boundsStore = new CollaborationBoundsStore({ stateDir: collabDir, audit: collabAudit, now: this.#now });
    this.#boundsStore.load();
    this.#subscriptions = new MissionSubscriptionStore({ stateDir: collabDir, audit: collabAudit, now: this.#now, journalObserver: this.#journalObserver(), authorityVerifier: this.#authorityVerifier() });
    this.#subscriptions.load();
    this.#deliveries = new NotificationDeliveryStore({ stateDir: collabDir, audit: collabAudit, now: this.#now, transportObserver: this.#transportObserver() });
    this.#deliveries.load();
    this.#collab = new CollaborationMessageRuntime({
      eventLog: opts.presence.eventLog, stateDir: collabDir,
      identity: this.#identityPort(), boundsStore: this.#boundsStore,
      delivery: this.#deliveryPort(),
      audit: collabAudit, now: this.#now,
    });
    this.#channelBindings = new ChannelIdentityBindingStore({ stateDir: join(this.#ordisDir, "channels"), audit: collabAudit, now: this.#now });
  }

  // ---- read-only accessors (the RPC layer + the witness drive these) -----

  get identityStore(): AssistantIdentityStore { return this.#identityStore; }
  get principalBindings(): PrincipalContextBindingStore { return this.#principalBindings; }
  get agentBindings(): GovernedAgentBindingStore { return this.#agentBindings; }
  get supervision(): SupervisionProjection { return this.#supervision; }
  get delegation(): OrdisDelegation { return this.#delegation; }
  get boundsStore(): CollaborationBoundsStore { return this.#boundsStore; }
  get subscriptions(): MissionSubscriptionStore { return this.#subscriptions; }
  get deliveries(): NotificationDeliveryStore { return this.#deliveries; }
  get collab(): CollaborationMessageRuntime { return this.#collab; }
  get channelBindings(): ChannelIdentityBindingStore { return this.#channelBindings; }
  get identityStatus(): OrdisIdentityStatus { return this.#identityStatus; }
  get recovery(): { loaded: number; quarantined: number } { return this.#recovery; }
  interventions(): readonly Array<{ admissionId: string; missionId: string; kind: string; detail: string; createdAt: number }> { return this.#interventions; }

  // ---- host-driven identity bootstrap (creation ONLY while absent) --------

  /** Host-driven creation: the host first creates the kind-"core" anchor
   *  session via the SessionsStore surface, then createIdentity. "corrupt"
   *  / "anchor-missing" are NEVER auto-repaired (fail closed). */
  bootstrapIdentity(): Result<AssistantIdentity> {
    const st = this.#identityStore.status();
    if (st.status === "ok" && st.identity) return { ok: true, value: st.identity };
    if (st.status !== "absent") return { ok: false, reason: "identity store is '" + st.status + "' — creation refused (fail closed; never auto-repaired)" + (st.reason ? " (" + st.reason + ")" : "") };
    if (!this.enabled) return { ok: false, reason: "ordis: the D-001 opt-in is OFF — the identity is NEVER bootstrapped (bit-identical baseline)" };
    const session = this.#opts.sessions.create("Ordis core anchor (" + this.assistantIdDefault + ")", undefined, "core");
    const created = this.#identityStore.createIdentity({ assistantId: this.assistantIdDefault, coreSessionId: session.id });
    if (created.ok) {
      this.#identityStatus = "ok";
      this.#opts.audit.note("ordis.identity.bootstrapped", { assistantId: this.assistantIdDefault, coreSessionId: session.id });
    }
    return created;
  }

  // ---- principal context (CF-D02: per-principal isolated core context) ---

  /** Ensure the principal's OWN kind-"core" context session + binding
   *  (host flow: create via the sessions surface BEFORE bind). A REVOKED
   *  principal is TERMINAL — never re-bound (CF-D02/D-N12); an orphaned
   *  principal (runtime-unresolvable) is INACCESSIBLE — never silently
   *  re-bound. */
  ensurePrincipalContext(principalId: string): Result<{ principalId: string; coreContextSessionId: string }> {
    const pid = String(principalId ?? "").trim();
    if (!pid) return { ok: false, reason: "principal: the host-derived principal is required (never a caller string)" };
    if (this.#opts.isPrincipalResolvable && !this.#opts.isPrincipalResolvable(pid)) {
      return { ok: false, reason: "principal '" + pid + "' is NO LONGER runtime-resolvable — the context is INACCESSIBLE (fail closed; never silently re-bound)" };
    }
    const existing = this.#principalBindings.getBinding(pid);
    if (existing && existing.revocation) {
      return { ok: false, reason: "principal '" + pid + "' context is REVOKED (terminal) — re-binding is refused (CF-D02)" };
    }
    const active = this.#principalBindings.assertActive(pid);
    if (active.ok) return { ok: true, value: { principalId: pid, coreContextSessionId: active.value.coreContextSessionId } };
    if (!this.enabled) return { ok: false, reason: "ordis: the D-001 opt-in is OFF — no context is created (bit-identical baseline)" };
    const session = this.#opts.sessions.create("Ordis context (" + pid + ")", undefined, "core");
    const bound = this.#principalBindings.bind({
      principalId: pid,
      ownerRef: {
        technicalPrincipalId: pid,
        logicalOwner: typeof this.#opts.ownerPrincipalId === "string" && this.#opts.ownerPrincipalId.trim().length > 0 ? this.#opts.ownerPrincipalId.trim() : pid,
      },
      coreContextSessionId: session.id,
    });
    if (!bound.ok) return { ok: false, reason: bound.reason };
    return { ok: true, value: { principalId: pid, coreContextSessionId: session.id } };
  }

  // ---- the vertical delegation flow (authenticated principal -> reference)

  /** The D-001 vertical flow: ensurePrincipalContext -> authority ceiling
   *  (AU-5 intersection) -> governed agent binding (independent session,
   *  REUSE) -> delegation.delegate (the persisted admission + the mission
   *  reference BEFORE execution — D-04a) -> binding state observation.
   *  Returns the MissionReference (the durable handle); execution runs
   *  queued through the REAL governed launch seam. */
  async delegate(principalId: string, req: {
    task: string; idempotencyKey: string;
    agentId?: string; deadlineAt?: number; effort?: string;
    /** D-W03 (pre-build arbitration): objective-bound delegations carry
     *  the HOST-DERIVED objective id + the AUTHORITATIVE accounting binding
     *  through to the DelegationRequest (the S-B seam verifies it; the
     *  persisted admission sidecar records it). The model proposes the task
     *  ONLY — the runtime confers these, NEVER implicitly by the model.
     *  Absent => task-only delegation (no objective binding; NO fabrication;
     *  an incoherent binding fail-closes downstream). */
    objectiveId?: string;
    accountingBinding?: AuthoritativeAccountingBinding;
  }): Promise<{ ok: true; reference: MissionReference; agentId: string } | { ok: false; code: string; reason: string }> {
    if (!this.enabled) return { ok: false, code: "d001_opt_in_off", reason: "the D-001 opt-in is OFF — governed delegation NEVER runs (bit-identical baseline)" };
    const ctx = this.ensurePrincipalContext(principalId);
    if (!ctx.ok) return { ok: false, code: "d001_principal_unbound", reason: ctx.reason };
    const ceiling = this.#ceilingFor(principalId);
    if (!ceiling || ceiling.length === 0) return { ok: false, code: "d001_authority_unavailable", reason: "the AU-5 authority intersection is EMPTY for the principal — delegate REFUSES (fail closed; an empty ceiling authorizes NOTHING)" };
    // The governed agent binding (the independent worker session — REUSE
    // of the SessionsStore surface; the AgentRuntime spawn path is NOT
    // used: its #run loop is LEGACY ONLY, D-02b/D-02c).
    let agentId = typeof req.agentId === "string" ? req.agentId.trim() : "";
    if (agentId) {
      const ab = this.#agentBindings.getBinding(agentId);
      if (!ab) return { ok: false, code: "d001_agent_binding_unknown", reason: "agent binding '" + agentId + "' does not exist — refuse (possession authorizes NOTHING)" };
      if (ab.ownerPrincipalId !== principalId) return { ok: false, code: "d001_scope", reason: "agent binding '" + agentId + "' belongs to another principal — refuse (D-01d)" };
      if (ab.state === "terminal") return { ok: false, code: "d001_agent_terminal", reason: "agent binding '" + agentId + "' is TERMINAL (evidence-derived) — refuse" };
    } else {
      agentId = "ordis-agent-" + stableHash({ p: principalId, k: req.idempotencyKey, t: req.task }).replace(/[^a-z0-9]/gi, "").slice(0, 24);
      // F-2 fix (S-D phase-2 finding, lead ruling): the minted agentId is
      // DETERMINISTIC (hash of principal+key+task) — a same-key
      // retransmission MUST REUSE the existing binding (CF-D01: same
      // admission, NO second launch) instead of colliding with bind() and
      // refusing BEFORE S-B's idempotency layer. Reuse ONLY when the
      // existing binding is owned by this principal and NON-terminal;
      // otherwise refuse with the SAME codes as the explicit-agentId path.
      // (F-3 residual: the session-create-then-bind order is mandated by
      // S-A — a bind refusal can still leave an inert orphan session; the
      // reuse path removes the main orphan source. Disclosed, minor.)
      const existing = this.#agentBindings.getBinding(agentId);
      if (existing) {
        if (existing.ownerPrincipalId !== principalId) return { ok: false, code: "d001_scope", reason: "the deterministic agent id '" + agentId + "' is already bound to another principal — refuse (D-01d)" };
        if (existing.state === "terminal") return { ok: false, code: "d001_agent_terminal", reason: "the deterministic agent '" + agentId + "' is TERMINAL (evidence-derived) — refuse" };
        // reuse: NO new session, NO bind — S-B's CF-D01 returns the SAME reference
      } else {
        const session = this.#opts.sessions.create("Ordis minion (" + agentId + ")", undefined);
        const bound = this.#agentBindings.bind({ agentId, ownerPrincipalId: principalId, sessionId: session.id, authorityCeiling: ceiling });
        if (!bound.ok) return { ok: false, code: "d001_agent_binding_refused", reason: bound.reason };
      }
    }
    const delegationReq: DelegationRequest = {
      principalId,
      idempotencyKey: String(req.idempotencyKey ?? ""),
      task: String(req.task ?? ""),
      agentBindingRef: agentId,
      authorityCeiling: ceiling,
      ...(req.objectiveId !== undefined && req.objectiveId.length > 0 ? { objectiveId: req.objectiveId } : {}),
      ...(req.accountingBinding ? { accountingBinding: req.accountingBinding } : {}),
      ...(req.deadlineAt !== undefined ? { deadlineAt: req.deadlineAt } : {}),
    };
    const res = await this.#delegation.delegate(delegationReq);
    if (!res.ok) return { ok: false, code: res.code, reason: res.reason };
    // Binding state observation (best-effort; the admission is
    // AUTHORITATIVE — a failed observation write never fakes progress).
    try {
      this.#agentBindings.setState(agentId, { to: "delegating" });
      this.#agentBindings.addMissionRef(agentId, res.value.missionId);
    } catch { /* observational only */ }
    this.#opts.audit.note("ordis.delegate.returned", { principalId, admissionId: res.value.admissionId, missionId: res.value.missionId, agentId, state: res.value.state });
    return { ok: true, reference: res.value, agentId };
  }

  // ---- scoped reads / mutatives (thin pass-throughs; host-derived caller)

  getStatus(handle: string, principalId: string) { return this.#delegation.getStatus(handle, principalId); }
  listMissions(principalId: string) { return this.#delegation.listMissions(principalId); }
  getReference(handle: string, principalId: string) { return this.#delegation.getReference(handle, principalId); }
  requestCancellation(admissionId: string, principalId: string) { return this.#delegation.requestCancellation(admissionId, principalId); }
  confirmCancellation(admissionId: string, principalId: string) { return this.#delegation.confirmCancellation(admissionId, principalId); }
  reAdmit(admissionId: string, principalId: string) { return this.#delegation.reAdmit(admissionId, principalId); }
  runInteractiveWork<T>(fn: () => Promise<T>) { return this.#delegation.runInteractiveWork(fn); }
  supervise(subject: SupervisionSubjectInput, principalId: string) { return this.#supervision.supervise(subject, { principalId }); }
  pendingWorkCount(): number { return this.#delegation.pendingWorkCount(); }
  isQuiescent(): boolean { return this.#delegation.isQuiescent(); }
  beginShutdown(): void { this.#delegation.beginShutdown(); }
  completeShutdown(timeoutMs: number) { return this.#delegation.completeShutdown(timeoutMs); }
  assertHandoverSafe(): void { this.#delegation.assertHandoverSafe(); }
  unresolvedInventory() { return this.#delegation.unresolvedInventory(); }

  // ---- collaboration / subscriptions / deliveries (S-C pass-throughs) ----

  openCollaborationThread(input: Parameters<CollaborationBoundsStore["openThread"]>[0]) { return this.#boundsStore.openThread(input); }
  advanceCollaboration(boundsId: string, step: { iteration?: boolean; message?: boolean; progress?: boolean }) { return this.#boundsStore.advance(boundsId, step); }
  terminateCollaboration(boundsId: string, reason: string) { return this.#boundsStore.terminate(boundsId, reason); }
  collaborationAggregateFor(budgetReservationId: string) { return this.#boundsStore.aggregateFor(budgetReservationId); }
  subscribeToMission(input: Parameters<MissionSubscriptionStore["subscribe"]>[0]) { return this.#subscriptions.subscribe(input); }
  revokeSubscription(subscriptionId: string, input: { revokedBy: string; authorityRef?: string }) { return this.#subscriptions.revoke(subscriptionId, input); }
  subscriptionDeliveryGate(subscriptionId: string, input: { triggerState: string; currentAuthorityVerified: boolean }) { return this.#subscriptions.deliveryGate(subscriptionId, input); }
  receiveNotificationEvent(input: Parameters<NotificationDeliveryStore["receiveEvent"]>[0]) { return this.#deliveries.receiveEvent(input); }
  reserveDelivery(deliveryId: string) { return this.#deliveries.reserve(deliveryId); }
  markDeliverySent(deliveryId: string) { return this.#deliveries.markSent(deliveryId); }
  acknowledgeDelivery(deliveryId: string, evidence: NonNullable<NotificationDelivery["transportEvidence"]>) { return this.#deliveries.acknowledge(deliveryId, evidence); }
  markDeliveryUncertain(deliveryId: string) { return this.#deliveries.markUncertain(deliveryId); }
  deliveryRequiresIntervention(deliveryId: string) { return this.#deliveries.requiresIntervention(deliveryId); }
  deliveryCanResend(deliveryId: string) { return this.#deliveries.canResend(deliveryId); }
  postCollaborationMessage(input: Parameters<CollaborationMessageRuntime["postMessage"]>[0]) { return this.#collab.postMessage(input); }
  collaborationAfterInterruption(input: Parameters<CollaborationMessageRuntime["receiveAfterInterruption"]>[0]) { return this.#collab.receiveAfterInterruption(input); }

  // ---- the CF-D03 identity port (host-derived runtime resolution) --------

  // ---- the CF-D03 identity port v2 (D-W05: FULL host-derived record,
  // persistent assistant verification, BOTH-PARTIES scope, in-scope
  // evidence ownership, DURABLE progress derivation). The v1 shape FAILS
  // CLOSED at the runtime echo check — rewired per S-C D-W05/D-W06.

  #identityPort(): OrdisCollaborationIdentityPort {
    const ownerPrincipal = typeof this.#opts.ownerPrincipalId === "string" && this.#opts.ownerPrincipalId.trim().length > 0 ? this.#opts.ownerPrincipalId.trim() : "admin";
    return {
      resolveParty: (party: CollaborationParty): ResolvedCollaborationParty | null => {
        if (!party || typeof party.id !== "string" || party.id.length === 0) return null;
        if (party.kind === "assistant") {
          // D-W05.2: verified against the PERSISTENT identity record
          // (assistantId match) — NOT merely "identity status ok".
          const st = this.#identityStore.status();
          if (st.status !== "ok" || !st.identity || st.identity.assistantId !== party.id) return { bound: false, kind: "assistant", id: party.id };
          return { bound: true, kind: "assistant", id: party.id, principalId: ownerPrincipal };
        }
        if (party.kind === "agent") {
          const ab = this.#agentBindings.getBinding(party.id);
          return ab ? { bound: true, kind: "agent", id: party.id, principalId: ab.ownerPrincipalId } : { bound: false, kind: "agent", id: party.id };
        }
        return null;
      },
      resolveAssistantIdentity: (assistantId: string): { bound: boolean; assistantId: string } | null => {
        const aid = String(assistantId ?? "").trim();
        if (!aid) return null;
        const st = this.#identityStore.status();
        if (st.status !== "ok" || !st.identity) return { bound: false, assistantId: aid };
        return { bound: st.identity.assistantId === aid, assistantId: aid };
      },
      resolveMissionScope: (ctx: { missionId: string; sender: ResolvedCollaborationParty; recipient: ResolvedCollaborationParty }): { inScope: boolean; reason?: string } | null => {
        return this.#missionScopeFor(ctx);
      },
      verifyEvidenceRefInScope: (ref: string, ctx: { missionId: string; sender: ResolvedCollaborationParty; recipient: ResolvedCollaborationParty }): boolean => {
        // D-W05.4: collaboration-scope OWNERSHIP — "journal:<missionId>"
        // verifies the missionId is in scope for THIS collaboration (BOTH
        // parties) AND the fold KNOWS it. Fold-known WITHOUT scope
        // ownership refuses (UNKNOWN_NOT_ABSENT fails closed).
        if (typeof ref !== "string" || !ref.startsWith("journal:")) return false;
        const missionId = ref.slice("journal:".length);
        if (!missionId || !ctx || missionId !== ctx.missionId) return false;
        const scope = this.#missionScopeFor(ctx);
        if (!scope || scope.inScope !== true) return false;
        const fold = this.#opts.presence.missionFoldProbe(missionId);
        return fold.kind === "known";
      },
      observeCollaborationProgress: (ctx: { boundsId: string; missionId: string }): { progress: boolean; evidence?: string } | null => {
        // D-W05.6: DURABLE derivation ONLY (the caller flag never credits):
        // an active (non-CLOSED) fold OR a derived terminal outcome is
        // durable evidence; anything else credits NOTHING (stagnation
        // accumulates => bounded termination — fail-safe).
        if (!ctx || typeof ctx.missionId !== "string" || !ctx.missionId) return null;
        const fold = this.#opts.presence.missionFoldProbe(ctx.missionId);
        if (fold.kind !== "known") return { progress: false };
        if (fold.status !== "CLOSED") return { progress: true, evidence: "fold:" + fold.status };
        const derived = deriveContributionOutcome(this.#opts.presence.missionEvidenceProbe(ctx.missionId));
        if (derived === "succeeded" || derived === "failed") return { progress: true, evidence: "journal-outcome:" + derived };
        return { progress: false };
      },
      predecessorOutcome: (missionId: string): PredecessorOutcome => {
        if (!missionId) return "unknown";
        const fold = this.#opts.presence.missionFoldProbe(missionId);
        if (fold.kind === "unknown") return "unknown"; // UNKNOWN_NOT_ABSENT
        if (fold.kind === "absent") return "unknown";
        const derived = deriveContributionOutcome(this.#opts.presence.missionEvidenceProbe(missionId));
        if (derived === "succeeded" || derived === "failed" || derived === "indeterminate") return derived;
        return "pending";
      },
    };
  }

  /** D-W05.3: the BOTH-PARTIES relationship — the mission belongs to the
   *  sender's principal AND is in the recipient's principal scope.
   *  Admission EXISTENCE alone authorizes NOTHING. */
  #missionScopeFor(ctx: { missionId: string; sender: ResolvedCollaborationParty; recipient: ResolvedCollaborationParty }): { inScope: boolean; reason?: string } | null {
    if (!ctx || typeof ctx.missionId !== "string" || !ctx.missionId) return null;
    const rec = this.#delegation.admissionForMission(ctx.missionId);
    if (!rec) return { inScope: false, reason: "mission " + ctx.missionId + " has no admission record — unknown mission" };
    const senderPrincipal = ctx.sender?.principalId;
    const recipientPrincipal = ctx.recipient?.principalId;
    if (!senderPrincipal || !recipientPrincipal) return { inScope: false, reason: "a party lacks a host-derived principalId — refuse" };
    if (rec.principalId !== senderPrincipal) return { inScope: false, reason: "the mission belongs to principal " + rec.principalId + ", not the sender's " + senderPrincipal };
    if (rec.principalId !== recipientPrincipal) return { inScope: false, reason: "the mission is out of the recipient's principal scope (" + recipientPrincipal + ")" };
    return { inScope: true };
  }

  /** D-W06.1: the REAL journal observation (trigger derivation) — wired
   *  over presence.missionFoldProbe; absent/unknown => null (no trigger;
   *  UNKNOWN_NOT_ABSENT never reads as terminal). */
  #journalObserver(): MissionJournalObserver {
    return {
      missionState: (missionId: string): string | null => {
        const fold = this.#opts.presence.missionFoldProbe(missionId);
        return fold.kind === "known" ? fold.status : null;
      },
    };
  }

  /** D-W06.3: the host-derived CURRENT-authority verifier — the caller
   *  boolean authorizes NOTHING; derived from the EXISTING authority
   *  stack (active binding + non-empty ceiling + mission ownership). */
  #authorityVerifier(): CurrentAuthorityVerifier {
    return {
      verifyCurrentAuthority: (principalId: string, scope: { objectiveId?: string; missionId?: string }): boolean => {
        const pid = String(principalId ?? "").trim();
        if (!pid) return false;
        const active = this.#principalBindings.assertActive(pid);
        if (!active.ok) return false;
        const ceiling = this.#ceilingFor(pid);
        if (!ceiling || ceiling.length === 0) return false;
        if (scope && typeof scope.missionId === "string" && scope.missionId.length > 0) {
          const rec = this.#delegation.admissionForMission(scope.missionId);
          if (!rec || rec.principalId !== pid) return false;
        }
        return true;
      },
    };
  }

  /** D-W06.2/4: the internal WebUI/API transport observation — a receipt
   *  exists iff sendNotification ACTUALLY enqueued to the destination
   *  session. Enqueue-level observation (NOT client-read confirmation) —
   *  disclosed in the REV-D-001-05 delivery. */
  #transportObserver(): TransportObservationPort {
    return {
      observe: (delivery: NotificationDelivery): TransportObservation => {
        if (!delivery || typeof delivery.destinationRef !== "string" || delivery.destinationRef.length === 0) return { observed: false, reason: "no delivery record" };
        const receipt = this.#transportReceipts.get(delivery.destinationRef);
        if (!receipt) return { observed: false, reason: "no transport receipt for destination " + delivery.destinationRef + " — the transport never enqueued (fail closed)" };
        return { observed: true, evidence: { kind: "webui-api-transport", ref: delivery.sourceEventId, correlatedTo: "sourceEventId" } };
      },
    };
  }

  /** D-W05.7: the delivery hook — the synchronous port can only observe
   *  ACCEPTANCE into the recipient's governed session surface (chat.queue);
   *  completion is the transport observer's concern (D-W06). No
   *  deliverToSession wired => delivered:false (NEVER smoothed). */
  #deliveryPort(): CollaborationDeliveryPort {
    return {
      deliver: (req: Parameters<CollaborationDeliveryPort["deliver"]>[0]): { delivered: boolean; evidenceRef?: string; reason?: string } => {
        const send = this.#opts.deliverToSession;
        if (!send) return { delivered: false, reason: "the delivery surface (deliverToSession) is not wired — the message persists but is NOT delivered (fail closed)" };
        const recipient = req?.recipient;
        if (!recipient || recipient.kind !== "agent" || typeof recipient.id !== "string" || !recipient.id) return { delivered: false, reason: "the recipient is not a bound agent session surface" };
        const ab = this.#agentBindings.getBinding(recipient.id);
        if (!ab || !ab.sessionId) return { delivered: false, reason: "the recipient agent has no session (binding absent) — not delivered" };
        const intent = req?.message && typeof req.message.intent === "string" ? req.message.intent : "message";
        const senderId = req?.message && req.message.sender && typeof req.message.sender.id === "string" ? req.message.sender.id : "unknown";
        const content = req?.message && typeof req.message.content === "string" ? req.message.content : "";
        const text = "[ordis collaboration] " + intent + " from " + senderId + ": " + content;
        try {
          send(ab.sessionId, text);
          return { delivered: true, evidenceRef: "session-accept:" + ab.sessionId };
        } catch (err) {
          return { delivered: false, reason: "the session surface refused the enqueue: " + String(err instanceof Error ? err.message : err) };
        }
      },
    };
  }

  /** D-W06 transport: the lead's INTERNAL WebUI/API transport send for a
   *  notification delivery. Destination vocabulary "session:<id>"; the
   *  enqueue into the destination session IS the observable transport
   *  action (the receipt recorded here is the observation basis for the
   *  acknowledge transition). markSent follows the enqueue. */
  sendNotification(deliveryId: string): Result<{ deliveryId: string; receipt: string }> {
    const did = String(deliveryId ?? "").trim();
    const delivery = this.#deliveries.get(did);
    if (!delivery) return { ok: false, reason: "delivery '" + did + "' not found" };
    const dest = String(delivery.destinationRef ?? "");
    if (!dest.startsWith("session:")) return { ok: false, reason: "destinationRef '" + dest + "' is not a session surface — the internal transport refuses (fail closed)" };
    const sessionId = dest.slice("session:".length);
    if (!sessionId) return { ok: false, reason: "empty destination session" };
    const session = this.#opts.sessions.get(sessionId);
    if (!session) return { ok: false, reason: "destination session '" + sessionId + "' does not exist — refuse (never deliver into the void)" };
    const send = this.#opts.deliverToSession;
    if (!send) return { ok: false, reason: "the delivery surface (deliverToSession) is not wired — the notification is NOT sent (fail closed)" };
    const text = "[ordis notification] mission " + String(delivery.missionId ?? "?") + " event " + String(delivery.sourceEventId ?? "?") + " (delivery " + did + ")";
    try {
      send(sessionId, text);
    } catch (err) {
      return { ok: false, reason: "the session surface refused the enqueue: " + String(err instanceof Error ? err.message : err) };
    }
    const receipt = "enqueue:" + sessionId + ":" + String(this.#now());
    this.#transportReceipts.set(dest, { receipt, at: this.#now() });
    try { this.#deliveries.markSent(did); } catch { /* the receipt stands; the store refuses the transition if its state machine forbids it */ }
    this.#opts.audit.note("ordis.notify.sent", { deliveryId: did, destinationRef: dest, receipt });
    return { ok: true, value: { deliveryId: did, receipt } };
  }

  /** D-W06.2: the acknowledge transition — the evidence is DERIVED from
   *  the transport receipt (NEVER caller-supplied): the runtime's
   *  transport observer independently confirms it (exact-match check). */
  acknowledgeNotification(deliveryId: string): Result<unknown> {
    const did = String(deliveryId ?? "").trim();
    const delivery = this.#deliveries.get(did);
    if (!delivery) return { ok: false, reason: "delivery '" + did + "' not found" };
    const dest = String(delivery.destinationRef ?? "");
    const receipt = this.#transportReceipts.get(dest);
    if (!receipt) return { ok: false, reason: "no transport receipt for destination '" + dest + "' — sendNotification must run first (caller evidence authorizes NOTHING)" };
    const evidence = { kind: "webui-api-transport" as const, ref: String(delivery.sourceEventId), correlatedTo: "sourceEventId" as const };
    try {
      const res = this.#deliveries.acknowledge(did, evidence);
      this.#opts.audit.note("ordis.notify.acknowledged", { deliveryId: did, receipt: receipt.receipt });
      return { ok: true, value: res };
    } catch (err) {
      return { ok: false, reason: "acknowledge refused: " + String(err instanceof Error ? err.message : err) };
    }
  }

  // ---- the S-B adapter implementations -----------------------------------

  #ownerRefFor(principalId: string): DelegationOwnerRef | null {
    const b = this.#principalBindings.getBinding(principalId);
    if (!b) return null;
    return { technicalPrincipalId: b.ownerRef.technicalPrincipalId, logicalOwner: b.ownerRef.logicalOwner };
  }

  #sourceAuthorizations(principalId: string): readonly string[] {
    // MIRRORS the presence-gateway #ownerAuthorizations resolution (the
    // SAME host-configuration surface; per-principal STRICT isolation —
    // an unknown principal => [] => EMPTY ceiling => REFUSE fail closed).
    const map = this.#opts.ownerAuthorizationsByPrincipal;
    if (map && typeof map === "object") {
      const list = map[principalId];
      return Array.isArray(list) ? list.filter((x) => typeof x === "string" && x.trim().length > 0) : [];
    }
    const flat = this.#opts.ownerAuthorizations;
    return Array.isArray(flat) ? flat.filter((x) => typeof x === "string" && x.trim().length > 0) : [];
  }

  #ceilingFor(principalId: string): readonly string[] | null {
    // The AU-5 intersection computed by the EXISTING authority stack
    // (derivePresenceAuthority — acquireAuthority over the live grants;
    // an unauthenticated/unknown principal FAILS CLOSED, AU-6).
    const res = derivePresenceAuthority({
      grants: this.#opts.grants,
      principalId,
      sourceAuthorizations: this.#sourceAuthorizations(principalId),
      principalPolicy: this.#opts.principalPolicy ?? [],
      watchRemit: this.#opts.delegationRemit ?? [],
    });
    return res.ok ? res.binding.ceiling : null;
  }

  #governedLaunch(admission: DelegationAdmission, o: { signal: AbortSignal; launchProof?: GovernedLaunchProof }): Promise<{ ok: boolean; reason?: string; uncertain?: boolean }> {
    // THE governed launch: the REAL presence-gateway D-001 seam
    // (routeAct -> MissionLaunchReservation -> durable kernel -> chat()
    // WITH the per-invocation durable hook). The admission fields travel
    // BY VALUE (CF-D01). The worker session = the governed agent binding's
    // session (REUSE). An unreachable binding/session FAILS CLOSED.
    const ab = this.#agentBindings.getBinding(admission.agentBindingRef);
    if (!ab || !ab.sessionId) {
      return Promise.resolve({ ok: false, reason: "the governed agent binding session is missing/unreachable — the launch FAILS CLOSED (b3-6 discipline extended; no legacy fallback)", uncertain: false });
    }
    return this.#opts.presence.runAdmissionLaunch({
      admissionId: admission.admissionId,
      missionId: admission.missionId,
      task: admission.originalTask,
      ...(admission.missionRef.objectiveId !== undefined ? { objectiveId: admission.missionRef.objectiveId } : {}),
      principalId: admission.principalId,
      sessionId: ab.sessionId,
      remit: this.#opts.delegationRemit ?? [],
      signal: o.signal,
      // D-W01/D-W02 (REV-D-001-04): the VERIFIABLE launch handoff
      // travels BY VALUE into the seam — the authoritative accounting
      // binding (objective-bound), the contentHash identity witness,
      // the SHRUNK launch ceiling, the conserved reservation + deadline.
      // Absent (old proof / task-only) => the seam keeps its conservative
      // behavior (NO fabrication).
      ...(o.launchProof ? {
        contentHash: o.launchProof.contentHash,
        reservationId: o.launchProof.reservationId,
        deadlineAt: o.launchProof.deadlineAt,
        launchCeiling: o.launchProof.launchCeiling,
        ...(o.launchProof.accountingBinding ? { accountingBinding: o.launchProof.accountingBinding } : {}),
      } : {}),
    });
  }

  #observeJournal(missionId: string): JournalObservation {
    // The AUTHORITATIVE fold (C-W06: UNKNOWN_NOT_ABSENT — an unreadable
    // journal yields "unreadable", NEVER "absent").
    const fold = this.#opts.presence.missionFoldProbe(missionId);
    const observedAt = this.#now();
    if (fold.kind === "known") {
      return { kind: "known", missionId, status: fold.status, ...(fold.terminalReason !== undefined ? { terminalReason: fold.terminalReason } : {}), observedAt };
    }
    if (fold.kind === "absent") return { kind: "absent", missionId, observedAt };
    return { kind: "unreadable", missionId, observedAt };
  }

  #observeEvidence(admission: DelegationAdmission): MissionEvidence {
    // Terminal ONLY when the fold is CLOSED and the FROZEN derivation
    // (deriveContributionOutcome — never reimplemented) yields a
    // succeeded/failed outcome; an indeterminate/open/unreadable fold
    // NEVER fabricates an outcome.
    const observedAt = this.#now();
    const fold = this.#opts.presence.missionFoldProbe(admission.missionId);
    if (fold.kind === "unknown") return { kind: "unreadable", observedAt };
    if (fold.kind === "absent") return { kind: "open", observedAt };
    if (fold.status !== "CLOSED") return { kind: "open", observedAt };
    const evidence = this.#opts.presence.missionEvidenceProbe(admission.missionId);
    const derived = deriveContributionOutcome(evidence);
    if (derived === "succeeded" || derived === "failed") {
      return { kind: "terminal", outcome: derived, evidenceRefs: ["journal:" + admission.missionId], observedAt };
    }
    return { kind: "open", observedAt }; // indeterminate => NOT terminal
  }

  #aggregateCheck(principalId: string, admission: DelegationAdmission): { ok: true } | { ok: false; reason: string } {
    // LEAD RULING: D-001 delegations are TASK-ONLY (objective-bound
    // admissions are refused at the launch seam — PO-11). An unbound
    // launch has NO objective aggregate to consult at admission (the
    // frozen wake-path discipline); the C-F01 per-inference accounting
    // stays INSIDE the wired chat seam. The check confirms and NEVER
    // re-credits (monotonic).
    this.#opts.audit.note("ordis.aggregate.confirmed", { principalId, admissionId: admission.admissionId, missionId: admission.missionId, basis: "task-only delegation — no objective aggregate at admission (C-F01 per-inference accounting stays in the chat seam)" });
    return { ok: true };
  }

  #admissionRecord(missionId: string) {
    // The S-B raw lookup mapped to the SupervisionAdmissionPort shape
    // (S-B follow-up ruling: ownerPrincipalId = rec.principalId;
    // objectiveId = rec.missionRef.objectiveId; the CURRENT successor
    // for re-admitted missions).
    const rec = this.#delegation.admissionForMission(missionId);
    if (!rec) return undefined;
    return {
      admissionId: rec.admissionId,
      missionId: rec.missionId,
      state: rec.state,
      ownerPrincipalId: rec.principalId,
      ...(rec.missionRef.objectiveId !== undefined ? { objectiveId: rec.missionRef.objectiveId } : {}),
      ...(rec.refusalReason !== undefined ? { refusalReason: rec.refusalReason } : {}),
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    };
  }
}
