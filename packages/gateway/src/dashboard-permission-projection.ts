/**
 * P16-D (REV-G-001-55) — OWNER PERMISSION DASHBOARD PROJECTION (EXPERIMENTAL).
 *
 * A PURE projection of the FROZEN authority vocabulary onto the SEVEN
 * dashboard permission categories of the P15-C dashboard permission
 * contract (`experiments/whatsapp/DASHBOARD-PERMISSION-CONTRACT.md`).
 *
 * NO second IAM / permission store / cognitive runtime: every row is
 * derived by REUSING the frozen primitives —
 *   - `evaluateChannelAction` / `derivePrincipal` / `conversationScope` /
 *     `memoryScopeKey` (packages/gateway/src/core/channel-authority-p14.ts,
 *     FROZEN, read-only import);
 *   - the AUTH-06 `DispatchGate.revalidate(deviceId, tool)` SHAPE (the
 *     injection is STRUCTURAL — this module never constructs a gate);
 *   - the EXISTING grants host state (GrantsStore rows) and the
 *     host-authorized identity set (administration gate).
 *
 * Normative rules encoded here (contract §0):
 *  1. HOST-VERIFIED identity only — every row derives from a host-verified
 *     ChannelBinding / authenticated principal; NOTHING from message
 *     content, display names, mentions, phone numbers, chat names or model
 *     output. A message that claims an identity or a permission grants
 *     nothing.
 *  2. FAIL-CLOSED — an absent/unreadable/inapplicable policy produces an
 *     EXPLICIT refusal with a frozen ChannelDenial code; absence NEVER
 *     degrades to allow.
 *  3. EXACT rows, no wildcards — no inherited DM privileges; an authorized
 *     group never compensates for a missing sender permission.
 *  4. ADMINISTRATION is HOST-GATED — granted ONLY via identities explicitly
 *     authorized by the host; the set is EMPTY => NO administration
 *     (fail closed), NEVER an implicit "owner" fallback (AUTH-F02).
 *  5. READ-ONLY projection — the dashboard RENDERS a projection of host
 *     state; changing a permission is a host-side authenticated operator
 *     action that mutates host state, never a channel-side claim.
 *  6. EXPERIMENTAL — confers NO privileges on the frozen E001 vertical;
 *     `real_platform_validation: NOT_PERFORMED`.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. The module is PURE + deterministic (no I/O, no
 * clock, no network); the caller supplies the host state.
 */

import {
  evaluateChannelAction,
  derivePrincipal,
  conversationScope,
  memoryScopeKey,
} from "./core/channel-authority-p14.ts";
import type {
  ChannelBinding,
  ChannelPolicy,
  ChannelDecision,
  ChannelDenial,
  PrincipalAssociation,
} from "./core/channel-authority-p14.ts";

// ============================================================================
// The SEVEN dashboard permission categories (frozen contract §1)
// ============================================================================

export const DASHBOARD_CATEGORIES = [
  "conversational_access",
  "memory_read",
  "memory_write",
  "tool_access",
  "device_control",
  "communications",
  "administration",
] as const;

export type DashboardCategory = (typeof DASHBOARD_CATEGORIES)[number];

/** The dashboard category labels (the UI renders these as section titles). */
export const DASHBOARD_CATEGORY_LABELS: Record<DashboardCategory, string> = {
  conversational_access: "Conversational access",
  memory_read: "Memory read",
  memory_write: "Memory write",
  tool_access: "Tool access",
  device_control: "Device control",
  communications: "Communications",
  administration: "Administration (HOST-GATED)",
};

// ============================================================================
// The FIVE presentation states (REV-G-001-56 §5 refinement)
// ============================================================================

/** The FIVE permission states the owner must DISTINGUISH per row/person
 *  (not just allow/deny):
 *   - ASSEGNATI (assigned by policy/template)
 *   - EFFETTIVAMENTE DISPONIBILI (actually available now — granted AND the
 *     underlying capability/resource is present)
 *   - SUBORDINATI AD APPROVAZIONE (subordinate to an approval step)
 *   - REVOCATI (revoked)
 *   - CAPABILITY TEMPORANEAMENTE INDISPONIBILI (temporarily unavailable —
 *     e.g. resource offline) */
export const PERMISSION_STATES = [
  "assigned",
  "effectively_available",
  "subordinate_to_approval",
  "revoked",
  "capability_temporarily_unavailable",
] as const;

export type PermissionState = (typeof PERMISSION_STATES)[number];

export const PERMISSION_STATE_LABELS: Record<PermissionState, string> = {
  assigned: "ASSEGNATI",
  effectively_available: "EFFETTIVAMENTE DISPONIBILI",
  subordinate_to_approval: "SUBORDINATI AD APPROVAZIONE",
  revoked: "REVOCATI",
  capability_temporarily_unavailable: "CAPABILITY TEMPORANEAMENTE INDISPONIBILI",
};

/** The host availability signals the state derivation consumes (ALL optional
 *  — an unwired signal NEVER produces an availability claim, fail-closed
 *  epistemics). */
export interface PermissionStateContext {
  /** The LIVE grants host state (AUTH-06): the EXACT (deviceId, tool)
   *  entries currently present. A tool row whose grant entry is ABSENT =>
   *  REVOCATI (a revoked grant is NEVER projected as available). */
  readonly liveGrants?: readonly { readonly deviceId: string; readonly tool: string }[];
  /** The devices currently OFFLINE: an allowed row riding an offline device
   *  => CAPABILITY TEMPORANEAMENTE INDISPONIBILI. */
  readonly offlineDevices?: readonly string[];
  /** The devices the host marks TRUSTED (the EXISTING Tools-view trust
   *  discipline): an allowed tool row on an UNTRUSTED device =>
   *  SUBORDINATI AD APPROVAZIONE (the per-invocation approval step). */
  readonly trustedDevices?: readonly string[];
}

/** The underlying resource device of a row (the grant's device for tool
 *  rows; the target device for device-control rows). */
function rowDeviceOf(row: DashboardRow): string | undefined {
  if (row.grantRef !== undefined) return row.grantRef.deviceId;
  if (row.category === "device_control" && row.target.startsWith("device:")) {
    const parts = row.target.split(":");
    return parts.length >= 2 ? parts[1] : undefined;
  }
  return undefined;
}

/** Derive the FIVE-state presentation state of ONE projected row (PURE;
 *  deterministic). Precedence:
 *   1. REVOCATI — the row's EXACT host grant entry is absent from the wired
 *      LIVE grants state (AUTH-06 revocation), or the row's AUTH-06 recheck
 *      refused a revoked grant.
 *   2. CAPABILITY TEMPORANEAMENTE INDISPONIBILI — the allowed row rides a
 *      device in the wired OFFLINE set (resource offline).
 *   3. SUBORDINATI AD APPROVAZIONE — the allowed tool row rides a device the
 *      host does NOT mark trusted (the per-invocation approval discipline).
 *   4. EFFETTIVAMENTE DISPONIBILI — the allowed row AND the wired host
 *      availability signals confirm the underlying capability/resource is
 *      present.
 *   5. ASSEGNATI — every remaining row: the configuration-decided row whose
 *      availability refinement does NOT apply (allowed rows in a pure
 *      offline projection — "actually available now" is NEVER claimed
 *      without wired host signals — and denied rows, which carry their
 *      frozen refusal code). */
export function derivePermissionState(row: DashboardRow, ctx: PermissionStateContext = {}): PermissionState {
  // 1. REVOCATI (highest precedence — a revoked grant is NEVER available).
  if (row.grantRef !== undefined && ctx.liveGrants !== undefined) {
    const ref = row.grantRef;
    const present = ctx.liveGrants.some((g) => g.deviceId === ref.deviceId && g.tool === ref.tool);
    if (!present) return "revoked";
  }
  if ((row.category === "tool_access" || row.category === "device_control") && /revoked/i.test(row.reason)) {
    return "revoked";
  }
  const resourceDevice = rowDeviceOf(row);
  // 2. resource offline.
  if (row.allowed && resourceDevice !== undefined && ctx.offlineDevices !== undefined && ctx.offlineDevices.includes(resourceDevice)) {
    return "capability_temporarily_unavailable";
  }
  // 3. approval-gated tool use (untrusted device).
  if (row.category === "tool_access" && row.allowed && ctx.trustedDevices !== undefined && resourceDevice !== undefined && !ctx.trustedDevices.includes(resourceDevice)) {
    return "subordinate_to_approval";
  }
  // 4. actually available now (wired signals confirm presence).
  if (row.allowed && (ctx.liveGrants !== undefined || ctx.offlineDevices !== undefined || ctx.trustedDevices !== undefined)) {
    return "effectively_available";
  }
  // 5. ASSEGNATI (the default: configuration-decided; no availability claim).
  return "assigned";
}

/** Attach the derived state to every row of a category projection. */
function withStates(cat: DashboardCategoryProjection, ctx: PermissionStateContext | undefined): DashboardCategoryProjection {
  if (ctx === undefined) return cat;
  return { ...cat, rows: cat.rows.map((r) => ({ ...r, state: derivePermissionState(r, ctx) })) };
}

// ============================================================================
// Row shape (contract §1 "Dashboard row shape")
// ============================================================================

/** One EXACT permission row: a host-verified identity x a target, with an
 *  explicit allow/deny and — for EVERY denial — the frozen refusal code. */
export interface DashboardRow {
  readonly category: DashboardCategory;
  /** The host-verified principal (derivePrincipal over the binding) or the
   *  host principal for administration rows. */
  readonly subject: string;
  /** Host-verified binding dimensions (NEVER message-borne). */
  readonly account: string;
  readonly sender: string;
  readonly conversation: string;
  readonly isGroup: boolean;
  /** The exact target: an action / namespace / tool / device / recipient /
   *  administration capability. EXACT — no wildcard entries. */
  readonly target: string;
  readonly allowed: boolean;
  /** The frozen refusal code (present for EVERY denial; absent on allow). */
  readonly denial?: ChannelDenial;
  readonly reason: string;
  /** The frozen scope artifact (conversationScope / memoryScopeKey). */
  readonly scopeKey?: string;
  /** The FIVE presentation states (contract §5) — derived by
   *  derivePermissionState over the row + the wired host availability
   *  signals; ABSENT when no state context is available. */
  readonly state?: PermissionState;
  /** The EXACT host grant entry a tool row projects (AUTH-06 source;
   *  present ONLY on tool_access rows). */
  readonly grantRef?: { readonly deviceId: string; readonly tool: string };
}

function row(
  category: DashboardCategory,
  binding: ChannelBinding,
  target: string,
  decision: ChannelDecision,
  scopeKey?: string,
): DashboardRow {
  return {
    category,
    subject: decision.principalId,
    account: binding.account,
    sender: binding.sender ?? "",
    conversation: binding.conversation,
    isGroup: binding.isGroup,
    target,
    allowed: decision.admitted,
    ...(decision.denial !== undefined ? { denial: decision.denial } : {}),
    reason: decision.reason,
    ...(scopeKey !== undefined ? { scopeKey } : {}),
  };
}

// ============================================================================
// Category projectors 1-6 (pure functions over the frozen vocabulary)
// ============================================================================

/** Category 1 — conversational access: the bridge `chat` action (inbound
 *  admission). Group rows require an EXPLICIT group authorization and are
 *  rendered separately (isGroup flag); an authorized group NEVER
 *  compensates for a missing sender permission (derivePrincipal keeps the
 *  authenticated sender in the principal identity). */
export function projectConversationalAccess(
  binding: ChannelBinding,
  policy: ChannelPolicy | undefined,
  associations: readonly PrincipalAssociation[] = [],
): DashboardRow {
  const decision = evaluateChannelAction({ binding, action: "chat" }, policy, associations);
  return row("conversational_access", binding, "chat", decision, conversationScope(binding));
}

/** Category 2 — memory read. A memory-class action REQUIRES a declared
 *  namespace (absent => EXPLICIT refusal `memory_namespace_not_readable`,
 *  never an unscoped memory access). The namespace must be inside
 *  policy.readableMemory; the effective key is memoryScopeKey(binding, ns)
 *  — private-chat keys and group keys are STRUCTURALLY distinct. */
export function projectMemoryRead(
  binding: ChannelBinding,
  policy: ChannelPolicy | undefined,
  namespace: string | undefined,
  associations: readonly PrincipalAssociation[] = [],
): DashboardRow {
  const req = {
    binding,
    action: "memory.read",
    actionContract: { actionClass: "memory_read" as const },
    ...(namespace !== undefined ? { memoryNamespace: namespace } : {}),
  };
  const decision = evaluateChannelAction(req, policy, associations);
  const scopeKey = namespace !== undefined ? memoryScopeKey(binding, namespace) : undefined;
  return row("memory_read", binding, namespace ?? "(no namespace)", decision, scopeKey);
}

/** Category 3 — memory write. Write-ness is derived from BOTH the trusted
 *  contract AND the explicit memoryWrite flag; the namespace must be inside
 *  policy.writableMemory (ABSENT scope => EXPLICIT refusal
 *  `memory_namespace_not_writable` — a READ grant NEVER implies write). */
export function projectMemoryWrite(
  binding: ChannelBinding,
  policy: ChannelPolicy | undefined,
  namespace: string | undefined,
  associations: readonly PrincipalAssociation[] = [],
): DashboardRow {
  const req = {
    binding,
    action: "memory.write",
    actionContract: { actionClass: "memory_write" as const },
    ...(namespace !== undefined ? { memoryNamespace: namespace } : {}),
    ...(namespace !== undefined ? { memoryWrite: true } : {}),
  };
  const decision = evaluateChannelAction(req, policy, associations);
  const scopeKey = namespace !== undefined ? memoryScopeKey(binding, namespace) : undefined;
  return row("memory_write", binding, namespace ?? "(no namespace)", decision, scopeKey);
}

/** The AUTH-06 live-recheck SHAPE (structural subset of DispatchGate
 *  .revalidate — this module NEVER constructs a second gate). */
export type RevalidateFn = (deviceId: string, tool: string) => {
  readonly authorized: boolean;
  readonly reason?: string;
};

/** Category 4 — tool access. ONE row per EXACT (device, tool) grant row
 *  (no wildcard tool entries); a row is allowed ONLY when BOTH:
 *   (a) the frozen channel gate admits `tool:<name>` (policy whitelist), and
 *   (b) the AUTH-06 live recheck authorizes (deviceId, tool) — a grant
 *       revoked after compile is DENIED at dispatch (AUTH-06).
 *  Tools are DENIED until the host wiring is tested (fail-closed default):
 *  with NO grant rows the projection yields ZERO allowed rows. */
export function projectToolAccess(
  binding: ChannelBinding,
  policy: ChannelPolicy | undefined,
  grants: readonly { readonly deviceId: string; readonly tool: string }[],
  revalidate: RevalidateFn | undefined,
  associations: readonly PrincipalAssociation[] = [],
): DashboardRow[] {
  return grants.map((g) => {
    const action = "tool:" + g.tool;
    const decision = evaluateChannelAction(
      { binding, action, actionContract: { actionClass: "other" as const } },
      policy,
      associations,
    );
    if (!decision.admitted) {
      return { ...row("tool_access", binding, action, decision, conversationScope(binding)), grantRef: { deviceId: g.deviceId, tool: g.tool } };
    }
    // AUTH-06: the LIVE recheck at dispatch time (revocation is immediate).
    if (revalidate === undefined) {
      return {
        ...row("tool_access", binding, action, decision, conversationScope(binding)),
        grantRef: { deviceId: g.deviceId, tool: g.tool },
        allowed: false,
        denial: "action_not_allowed" as ChannelDenial,
        reason:
          "channel gate admitted but NO AUTH-06 recheck is wired -> EXPLICIT refusal (fail closed; the dispatch gate is REQUIRED, never optional)",
      };
    }
    const live = revalidate(g.deviceId, g.tool);
    if (!live.authorized) {
      return {
        ...row("tool_access", binding, action, decision, conversationScope(binding)),
        grantRef: { deviceId: g.deviceId, tool: g.tool },
        allowed: false,
        denial: "action_not_allowed" as ChannelDenial,
        reason: "AUTH-06 live recheck refused: " + String(live.reason ?? "grant revoked or not found at dispatch time"),
      };
    }
    return { ...row("tool_access", binding, action, decision, conversationScope(binding)), grantRef: { deviceId: g.deviceId, tool: g.tool } };
  });
}

/** Category 5 — device control: the binding's device dimension against
 *  policy.authorizedDevices (refusal `device_not_authorized`). An absent
 *  device scope is an EXPLICIT refusal (absence never degrades to allow).
 *  The linked device is listed as a first-class device binding with its
 *  pinned account; device rows NEVER originate from a message. */
export function projectDeviceControl(
  binding: ChannelBinding,
  policy: ChannelPolicy | undefined,
  operations: readonly string[] = ["status"],
): DashboardRow[] {
  const dev = binding.device;
  const devices = policy?.authorizedDevices;
  return operations.map((op) => {
    const target = "device:" + String(dev ?? "(none)") + ":" + op;
    if (policy === undefined || policy === null) {
      return {
        category: "device_control" as DashboardCategory,
        subject: derivePrincipal(binding),
        account: binding.account,
        sender: binding.sender ?? "",
        conversation: binding.conversation,
        isGroup: binding.isGroup,
        target,
        allowed: false,
        denial: "policy_unavailable" as ChannelDenial,
        reason: "no applicable channel policy (absent or unreadable) -> EXPLICIT refusal (fail-closed)",
        scopeKey: conversationScope(binding),
      };
    }
    const decision = evaluateChannelAction(
      { binding, action: "device." + op, device: dev },
      policy,
      [],
    );
    if (!decision.admitted) {
      return row("device_control", binding, target, decision, conversationScope(binding));
    }
    // An ABSENT device scope is an EXPLICIT refusal (fail closed — the
    // frozen gate only checks a DEFINED list; the projection is stricter).
    if (devices === undefined || dev === undefined || !devices.includes(dev)) {
      return {
        ...row("device_control", binding, target, decision, conversationScope(binding)),
        allowed: false,
        denial: "device_not_authorized" as ChannelDenial,
        reason: "no authorized device scope declared -> EXPLICIT refusal (fail closed; absence never degrades to allow)",
      };
    }
    return row("device_control", binding, target, decision, conversationScope(binding));
  });
}

/** Category 6 — communications: outbound (the bridge `reply` action). The
 *  reply target is ALWAYS the original chat (cross-chat forwarding is
 *  intentionally unavailable); requiresRecipient => an absent/empty
 *  recipient list is an EXPLICIT refusal (`recipient_required_but_absent`);
 *  recipients must be inside policy.authorizedRecipients (refusals
 *  `recipient_whitelist_missing` / `recipient_not_authorized`). */
export function projectCommunications(
  binding: ChannelBinding,
  policy: ChannelPolicy | undefined,
  recipients: readonly string[] | undefined,
  associations: readonly PrincipalAssociation[] = [],
): DashboardRow {
  // The bridge reply target is ALWAYS the original chat when the host
  // supplies NO recipient list; an EXPLICIT empty list passes through to the
  // frozen gate => EXPLICIT refusal (recipient_required_but_absent —
  // absence NEVER degrades to allow).
  const effective = recipients !== undefined ? recipients : [binding.conversation];
  const decision = evaluateChannelAction(
    {
      binding,
      action: "reply",
      actionContract: { requiresRecipient: true, actionClass: "communication" as const },
      recipients: effective,
    },
    policy,
    associations,
  );
  return row("communications", binding, "reply->" + effective.join(","), decision, conversationScope(binding));
}

// ============================================================================
// Category 7 — ADMINISTRATION (HOST-GATED), contract §1.7
// ============================================================================

/** The administration capability name (the EXACT target — no wildcards). */
export const ADMINISTRATION_CAPABILITY = "administration";

/** An administration refusal row (frozen refusal code; NEVER an allow). */
function adminRefusal(subject: string, denial: ChannelDenial, reason: string, target: string = ADMINISTRATION_CAPABILITY): DashboardRow {
  return {
    category: "administration",
    subject,
    account: "host",
    sender: "",
    conversation: "host-local",
    isGroup: false,
    target,
    allowed: false,
    denial,
    reason,
  };
}

/** An administration ALLOW row (host-verified identity + explicit
 *  applicable policy). */
function adminAllowed(subject: string, target: string = ADMINISTRATION_CAPABILITY): DashboardRow {
  return {
    category: "administration",
    subject,
    account: "host",
    sender: "",
    conversation: "host-local",
    isGroup: false,
    target,
    allowed: true,
    reason:
      "host-verified identity in the host-authorized set + an EXPLICIT applicable policy (contract §1.7: administration is granted ONLY via host-authorized identities)",
  };
}

/** The operator row target (DISTINGUISHABLE from the per-identity rows). */
export const ADMINISTRATION_SESSION_TARGET = ADMINISTRATION_CAPABILITY + " (session)";

/**
 * Category 7 — ADMINISTRATION (HOST-GATED). The frozen mapping (contract
 * §1.7) is the dispatch-gate principal binding (AUTH-F02: NO implicit
 * "owner" fallback — an absent principal fails closed), the explicit
 * local-op policy (AUTH-F01: absent => no local operation) and the
 * principal ceilings. Privileged actions require an explicit applicable
 * policy; absence => EXPLICIT refusal
 * (`privileged_action_without_applicable_policy`).
 *
 * The host-authorized identity set is maintained ONLY by the host (an
 * explicit list; EMPTY => NO administration is possible, fail closed); it
 * is NEVER derived from a chat participant, a phone number, a group role,
 * message content or model output. Every refusal states a FROZEN
 * ChannelDenial code.
 */
export function projectAdministration(
  operatorPrincipalId: string | undefined,
  hostAuthorizedIdentities: readonly string[] | undefined,
  administrationPolicy: ChannelPolicy | undefined,
): DashboardRow[] {
  const identities = hostAuthorizedIdentities ?? [];
  const rows: DashboardRow[] = [];
  const noPolicy = (subject: string, target: string = ADMINISTRATION_CAPABILITY): DashboardRow =>
    adminRefusal(
      subject,
      "privileged_action_without_applicable_policy",
      "administration is a PRIVILEGED action and requires an EXPLICIT applicable policy; none applies -> EXPLICIT refusal (fail closed; contract §1.7)",
      target,
    );
  const notInSet = (subject: string, target: string = ADMINISTRATION_CAPABILITY): DashboardRow =>
    adminRefusal(
      subject,
      "privileged_action_without_applicable_policy",
      "the principal is NOT in the host-authorized identity set -> EXPLICIT refusal (administration is host-gated; contract §0.4 — NEVER derivable from message content or model output)",
      target,
    );
  // (1) The host-authorized set is the SOURCE of administration authority.
  //     EMPTY => NO administration (fail closed; NEVER an implicit owner).
  if (identities.length === 0) {
    rows.push(
      adminRefusal(
        operatorPrincipalId ?? "(unauthenticated)",
        "privileged_action_without_applicable_policy",
        "the host-authorized identity set is EMPTY => NO administration is possible (fail closed; contract §0.4 — host-gated, NEVER an implicit owner fallback, AUTH-F02)",
      ),
    );
    return rows;
  }
  // (2) The EXPLICIT applicable policy: administration must be listed as an
  //     exact action (no wildcards). Absent/empty => refusal; present but
  //     not listing administration => action_not_allowed.
  const whitelist = administrationPolicy?.actionWhitelist;
  const policyApplicable =
    administrationPolicy !== undefined &&
    administrationPolicy !== null &&
    Array.isArray(whitelist) &&
    whitelist.length > 0;
  // (3) One row per host-authorized identity (the projection of the set).
  for (const identity of identities) {
    if (!policyApplicable) {
      rows.push(noPolicy(identity));
      continue;
    }
    if (!whitelist!.includes(ADMINISTRATION_CAPABILITY)) {
      rows.push(
        adminRefusal(
          identity,
          "action_not_allowed",
          "administration '" + ADMINISTRATION_CAPABILITY + "' is not in the explicit action whitelist -> refusal (exact rows, no wildcards)",
        ),
      );
      continue;
    }
    rows.push(adminAllowed(identity));
  }
  // (4) The CURRENT operator row: the runtime-authenticated principal is
  //     admitted ONLY when it IS a host-authorized identity (exact match)
  //     AND an explicit applicable policy exists. An ABSENT principal fails
  //     closed (AUTH-F02: NO implicit "owner" fallback).
  const operator = typeof operatorPrincipalId === "string" ? operatorPrincipalId.trim() : "";
  if (operator.length === 0) {
    rows.push(
      adminRefusal(
        "(unauthenticated)",
        "privileged_action_without_applicable_policy",
        "no runtime-authenticated principal is bound to the dashboard session -> EXPLICIT refusal (AUTH-F02: NO implicit owner fallback; fails closed)",
        ADMINISTRATION_SESSION_TARGET,
      ),
    );
  } else if (!identities.some((id) => id.trim().toLowerCase() === operator.toLowerCase())) {
    rows.push(notInSet(operator, ADMINISTRATION_SESSION_TARGET));
  } else if (!policyApplicable) {
    rows.push(noPolicy(operator, ADMINISTRATION_SESSION_TARGET));
  } else if (!whitelist!.includes(ADMINISTRATION_CAPABILITY)) {
    rows.push(
      adminRefusal(
        operator,
        "action_not_allowed",
        "administration '" + ADMINISTRATION_CAPABILITY + "' is not in the explicit action whitelist -> refusal (exact rows, no wildcards)",
        ADMINISTRATION_SESSION_TARGET,
      ),
    );
  } else {
    rows.push(adminAllowed(operator, ADMINISTRATION_SESSION_TARGET));
  }
  return rows;
}

// ============================================================================
// The FOUR configuration templates (EXPLICIT row sets — no wildcards, no
// inherited privileges; contract §0.3)
// ============================================================================

export interface DashboardTemplate {
  readonly id: "owner" | "collaborator" | "authorized-contact" | "unknown";
  readonly label: string;
  readonly description: string;
  /** The EXPLICIT ChannelPolicy of the template (a complete row set). */
  readonly policy: ChannelPolicy;
  /** The EXACT (deviceId, tool) grant rows (no wildcard entries). */
  readonly grantRows: readonly { readonly deviceId: string; readonly tool: string }[];
  /** The host-authorized identity set (EMPTY => NO administration). */
  readonly hostAuthorizedIdentities: readonly string[];
}

/** TEMPLATE 1 — Proprietario/owner: full host-gated administration. The
 *  administration grant rides ONLY the host-authorized identity set; every
 *  other row is an EXACT explicit row (no wildcards). Owner-role assignment
 *  requires VERIFIED host authority (the host-authorized identity set;
 *  empty => no owner). */
export const TEMPLATE_OWNER: DashboardTemplate = {
  id: "owner",
  label: "Proprietario (owner)",
  description:
    "Full host-gated administration: every category is an EXACT explicit row; administration ONLY via the host-authorized identity set (empty => no administration).",
  policy: {
    actionWhitelist: ["chat", "reply", "memory.read", "memory.write", "administration", "device.status", "tool:fs.read", "tool:fs.write"],
    privilegedActions: ["administration"],
    authorizedRecipients: ["template-subject-dm@s.whatsapp.net", "owner-recipient@s.whatsapp.net"],
    authorizedGroups: ["owner-group@g.us"],
    authorizedDevices: ["local", "owner-device@host"],
    readableMemory: ["oi.owner"],
    writableMemory: ["oi.owner"],
  },
  grantRows: [
    { deviceId: "local", tool: "fs.read" },
    { deviceId: "local", tool: "fs.write" },
  ],
  hostAuthorizedIdentities: ["admin"],
};

/** TEMPLATE 2 — Collaboratore/collaborator: SCOPED. Conversation + reply +
 *  read-only scoped memory; NO administration (empty host set); NO device
 *  control (empty device scope); NO tool grants (deny-by-default). A read
 *  grant NEVER implies write (writableMemory is explicitly EMPTY). */
export const TEMPLATE_COLLABORATOR: DashboardTemplate = {
  id: "collaborator",
  label: "Collaboratore (collaborator)",
  description:
    "Scoped: conversation + reply + read-only scoped memory; NO administration (empty host set); NO device control; NO tool grants.",
  policy: {
    actionWhitelist: ["chat", "reply", "memory.read"],
    privilegedActions: [],
    authorizedRecipients: ["template-subject-dm@s.whatsapp.net", "collab-recipient@s.whatsapp.net"],
    authorizedGroups: [],
    readableMemory: ["oi.collab"],
    writableMemory: [],
  },
  grantRows: [],
  hostAuthorizedIdentities: [],
};

/** TEMPLATE 3 — Contatto autorizzato/authorized-contact: conversation +
 *  reply ONLY (the reply target is the original chat). No memory, no
 *  tools, no devices, no administration. */
export const TEMPLATE_AUTHORIZED_CONTACT: DashboardTemplate = {
  id: "authorized-contact",
  label: "Contatto autorizzato (authorized contact)",
  description:
    "Conversation + reply only: the reply target is the original chat; no memory, no tools, no devices, no administration.",
  policy: {
    actionWhitelist: ["chat", "reply"],
    privilegedActions: [],
    authorizedRecipients: ["template-subject-dm@s.whatsapp.net", "contact-chat@s.whatsapp.net"],
    authorizedGroups: [],
  },
  grantRows: [],
  hostAuthorizedIdentities: [],
};

/** TEMPLATE 4 — Sconosciuto/unknown: EMPTY policy => EVERYTHING refused
 *  (no_applicable_policy / privileged_action_without_applicable_policy /
 *  policy_unavailable). An explicit EMPTY row set — absence is EXPLICIT,
 *  never a silent allow. */
export const TEMPLATE_UNKNOWN: DashboardTemplate = {
  id: "unknown",
  label: "Sconosciuto (unknown)",
  description:
    "Empty policy => EVERYTHING refused (EXPLICIT fail-closed; absence never degrades to allow). An explicit empty row set.",
  policy: {},
  grantRows: [],
  hostAuthorizedIdentities: [],
};

export const DASHBOARD_TEMPLATES: readonly DashboardTemplate[] = [
  TEMPLATE_OWNER,
  TEMPLATE_COLLABORATOR,
  TEMPLATE_AUTHORIZED_CONTACT,
  TEMPLATE_UNKNOWN,
];

// ============================================================================
// The projection input + matrix builder
// ============================================================================

export interface DashboardProjectionInput {
  /** HOST-VERIFIED bindings ONLY (contract §0.1). */
  readonly bindings: readonly ChannelBinding[];
  /** The applicable ChannelPolicy resolver (host-side). ABSENT/undefined =>
   *  EXPLICIT fail-closed refusal (policy_unavailable). */
  readonly policyFor?: (binding: ChannelBinding) => ChannelPolicy | undefined;
  /** The READ-ONLY projection of the host grants state (AUTH-06 source). */
  readonly grants?: readonly { readonly deviceId: string; readonly tool: string }[];
  /** The AUTH-06 live recheck shape (injected; never constructed here). */
  readonly revalidate?: RevalidateFn;
  /** The host-authorized identity set (administration gate; EMPTY => NO
   *  administration, fail closed). */
  readonly hostAuthorizedIdentities?: readonly string[];
  /** The explicit host administration policy (the privileged-action policy;
   *  ABSENT => EXPLICIT refusal privileged_action_without_applicable_policy). */
  readonly administrationPolicy?: ChannelPolicy;
  /** Explicit host-verified principal associations (frozen vocabulary). */
  readonly associations?: readonly PrincipalAssociation[];
  /** The host-declared memory namespaces to project (per binding). */
  readonly memoryNamespaces?: readonly string[];
  /** The host-declared device-control operations (default ["status"]). */
  readonly deviceOperations?: readonly string[];
  /** The runtime-authenticated operator principal (administration row). */
  readonly operatorPrincipalId?: string;
  /** The host availability signals for the FIVE presentation states
   *  (REV-G-001-56 §5). ABSENT => rows carry NO state (the pure offline
   *  projection claims NO availability — fail-closed epistemics). */
  readonly stateContext?: PermissionStateContext;
}

export interface DashboardCategoryProjection {
  readonly id: DashboardCategory;
  readonly label: string;
  readonly rows: readonly DashboardRow[];
  readonly note?: string;
}

export interface DashboardTemplateProjection {
  readonly id: DashboardTemplate["id"];
  readonly label: string;
  readonly description: string;
  readonly policy: ChannelPolicy;
  readonly grantRows: readonly { readonly deviceId: string; readonly tool: string }[];
  readonly hostAuthorizedIdentities: readonly string[];
  readonly categories: readonly DashboardCategoryProjection[];
}

export interface DashboardMatrix {
  readonly experimental: true;
  readonly realPlatformValidation: "NOT_PERFORMED";
  readonly hostAuthorizedIdentities: readonly string[];
  /** FALSE when the host-authorized set is EMPTY (fail closed). */
  readonly administrationAvailable: boolean;
  readonly categories: readonly DashboardCategoryProjection[];
  /** The READ-ONLY projection of the host grants state. */
  readonly grants: readonly { readonly deviceId: string; readonly tool: string }[];
  readonly templates: readonly DashboardTemplateProjection[];
  /** The SYNTHETIC offline graphical/functional proof block (contract §0.6:
   *  confers NO privileges; real_platform_validation NOT_PERFORMED). */
  readonly synthetic: SyntheticProof;
}

/** A representative host-verified DM binding used to project a TEMPLATE's
 *  explicit policy into the seven category row sets (the template is a
 *  POLICY configuration; the projection shows exactly what it grants /
 *  refuses for one host-verified identity). */
const TEMPLATE_PROJECTION_BINDING: ChannelBinding = {
  channel: "whatsapp",
  account: "template-subject@s.whatsapp.net",
  sender: "template-subject-sender@s.whatsapp.net",
  conversation: "template-subject-dm@s.whatsapp.net",
  isGroup: false,
  device: "local",
};

/** Project the six per-binding categories (administration is projected ONCE
 *  at the matrix level — it is host state, not per-binding). */
function projectBindingCategories(
  binding: ChannelBinding,
  policy: ChannelPolicy | undefined,
  ns: readonly string[],
  ops: readonly string[],
  input: DashboardProjectionInput,
): DashboardCategoryProjection[] {
  const associations = input.associations ?? [];
  return [
    {
      id: "conversational_access",
      label: DASHBOARD_CATEGORY_LABELS.conversational_access,
      rows: [projectConversationalAccess(binding, policy, associations)],
    },
    {
      id: "memory_read",
      label: DASHBOARD_CATEGORY_LABELS.memory_read,
      rows: ns.length > 0
        ? ns.map((n) => projectMemoryRead(binding, policy, n, associations))
        : [projectMemoryRead(binding, policy, undefined, associations)],
      ...(ns.length === 0 ? { note: "no host-declared namespace projected => the ABSENT-namespace refusal row (fail closed)" } : {}),
    },
    {
      id: "memory_write",
      label: DASHBOARD_CATEGORY_LABELS.memory_write,
      rows: ns.length > 0
        ? ns.map((n) => projectMemoryWrite(binding, policy, n, associations))
        : [projectMemoryWrite(binding, policy, undefined, associations)],
      ...(ns.length === 0 ? { note: "no host-declared namespace projected => the ABSENT-namespace refusal row (fail closed)" } : {}),
    },
    {
      id: "tool_access",
      label: DASHBOARD_CATEGORY_LABELS.tool_access,
      rows: projectToolAccess(binding, policy, input.grants ?? [], input.revalidate, associations),
      ...(input.grants === undefined || input.grants.length === 0
        ? { note: "deny-by-default: NO exact tool grant rows (fail-closed default; tools are DENIED until the host wiring is tested)" }
        : {}),
    },
    {
      id: "device_control",
      label: DASHBOARD_CATEGORY_LABELS.device_control,
      rows: projectDeviceControl(binding, policy, ops),
    },
    {
      id: "communications",
      label: DASHBOARD_CATEGORY_LABELS.communications,
      rows: [projectCommunications(binding, policy, undefined, associations)],
    },
  ];
}

/** Project the FULL dashboard matrix over the host-verified bindings. */
export function projectDashboardMatrix(input: DashboardProjectionInput): DashboardMatrix {
  const identities = input.hostAuthorizedIdentities ?? [];
  const bindings = input.bindings ?? [];
  const ns = input.memoryNamespaces ?? [];
  const ops = input.deviceOperations ?? ["status"];
  const categoryAcc: Record<string, DashboardRow[]> = {};
  const notes: Record<string, string> = {};
  for (const binding of bindings) {
    const policy = input.policyFor ? input.policyFor(binding) : undefined;
    for (const cat of projectBindingCategories(binding, policy, ns, ops, input)) {
      categoryAcc[cat.id] = [...(categoryAcc[cat.id] ?? []), ...cat.rows];
      if (cat.note !== undefined) notes[cat.id] = cat.note;
    }
  }
  // Administration is projected ONCE at the matrix level (host state).
  categoryAcc.administration = projectAdministration(
    input.operatorPrincipalId,
    identities,
    input.administrationPolicy,
  );
  const categories: DashboardCategoryProjection[] = DASHBOARD_CATEGORIES.map((id) =>
    withStates(
      {
        id,
        label: DASHBOARD_CATEGORY_LABELS[id],
        rows: categoryAcc[id] ?? [],
        ...(notes[id] !== undefined ? { note: notes[id] } : {}),
      },
      input.stateContext,
    ),
  );
  const templates: DashboardTemplateProjection[] = DASHBOARD_TEMPLATES.map((t) => ({
    id: t.id,
    label: t.label,
    description: t.description,
    policy: t.policy,
    grantRows: t.grantRows,
    hostAuthorizedIdentities: t.hostAuthorizedIdentities,
    categories: projectTemplateCategories(t).map((c) => withStates(c, t.id === "owner" ? OWNER_TEMPLATE_STATE_CTX : undefined)),
  }));
  return {
    experimental: true,
    realPlatformValidation: "NOT_PERFORMED",
    hostAuthorizedIdentities: identities,
    administrationAvailable: identities.length > 0,
    categories,
    grants: input.grants ?? [],
    templates,
    synthetic: projectSyntheticProof(),
  };
}

/** The owner template's state context: its grant rows are LIVE on the local
 *  device; the local device is online + trusted. */
const OWNER_TEMPLATE_STATE_CTX: PermissionStateContext = {
  liveGrants: TEMPLATE_OWNER.grantRows,
  offlineDevices: [],
  trustedDevices: ["local"],
};

/** Project ONE template's seven category row sets over the representative
 *  binding (the template's EXPLICIT policy, grant rows and host set). */
function projectTemplateCategories(template: DashboardTemplate): DashboardCategoryProjection[] {
  const binding = TEMPLATE_PROJECTION_BINDING;
  const namespaces = template.id === "owner" ? ["oi.owner"] : template.id === "collaborator" ? ["oi.collab"] : [];
  return [
    {
      id: "conversational_access",
      label: DASHBOARD_CATEGORY_LABELS.conversational_access,
      rows: [projectConversationalAccess(binding, template.policy, [])],
    },
    {
      id: "memory_read",
      label: DASHBOARD_CATEGORY_LABELS.memory_read,
      rows: namespaces.length > 0
        ? namespaces.map((n) => projectMemoryRead(binding, template.policy, n, []))
        : [projectMemoryRead(binding, template.policy, undefined, [])],
    },
    {
      id: "memory_write",
      label: DASHBOARD_CATEGORY_LABELS.memory_write,
      rows: namespaces.length > 0
        ? namespaces.map((n) => projectMemoryWrite(binding, template.policy, n, []))
        : [projectMemoryWrite(binding, template.policy, undefined, [])],
    },
    {
      id: "tool_access",
      label: DASHBOARD_CATEGORY_LABELS.tool_access,
      rows: projectToolAccess(binding, template.policy, template.grantRows, (deviceId, tool) =>
        template.grantRows.some((g) => g.deviceId === deviceId && g.tool === tool)
          ? { authorized: true }
          : { authorized: false, reason: "grant revoked or not found at dispatch time (AUTH-06)" },
      ),
      ...(template.grantRows.length === 0
        ? { note: "deny-by-default: NO exact tool grant rows (fail-closed default)" }
        : {}),
    },
    {
      id: "device_control",
      label: DASHBOARD_CATEGORY_LABELS.device_control,
      rows: projectDeviceControl(binding, template.policy, ["status"]),
    },
    {
      id: "communications",
      label: DASHBOARD_CATEGORY_LABELS.communications,
      rows: [projectCommunications(binding, template.policy, undefined, [])],
    },
    {
      id: "administration",
      label: DASHBOARD_CATEGORY_LABELS.administration,
      rows: projectAdministration(
        template.hostAuthorizedIdentities[0],
        template.hostAuthorizedIdentities,
        template.policy,
      ),
    },
  ];
}

// ============================================================================
// The SYNTHETIC offline proof block (contract §0.6; §3 deferred graphics)
// ============================================================================

export const SYNTHETIC_PROOF_LABEL =
  "SYNTHETIC — offline graphical/functional proof only; NOT real platform validation (real_platform_validation: NOT_PERFORMED)";

/** A DEDICATED synthetic account/conversation/sender set (clearly
 *  SYNTHETIC; never presented as real platform validation). Each binding
 *  exercises a DISTINCT, INTENTIONAL outcome of the projection. */
export const SYNTHETIC_FIXTURE_BINDINGS: readonly ChannelBinding[] = [
  {
    // Owner DM: admitted across every category (device bound + authorized).
    channel: "whatsapp",
    account: "synthetic-owner-account@s.whatsapp.net",
    sender: "synthetic-owner-sender@s.whatsapp.net",
    conversation: "synthetic-owner-dm@s.whatsapp.net",
    isGroup: false,
    device: "synthetic-device:1@s.whatsapp.net",
  },
  {
    // Guest DM: a DIFFERENT sender on the SAME account shape => a DISTINCT
    // principal (derivePrincipal keeps the sender) with its own device.
    channel: "whatsapp",
    account: "synthetic-guest-account@s.whatsapp.net",
    sender: "synthetic-guest-sender@s.whatsapp.net",
    conversation: "synthetic-guest-dm@s.whatsapp.net",
    isGroup: false,
    device: "synthetic-device:2@s.whatsapp.net",
  },
  {
    // Group: EXPLICITLY authorized group; the reply target is the group chat
    // (cross-chat forwarding intentionally unavailable).
    channel: "whatsapp",
    account: "synthetic-group-account@s.whatsapp.net",
    sender: "synthetic-group-sender@s.whatsapp.net",
    conversation: "synthetic-group-room@g.us",
    isGroup: true,
    device: "synthetic-device:1@s.whatsapp.net",
  },
  {
    // Unknown contact: device-less + outside every scope => EVERY row refuses
    // (the ASSEGNATI state: the configuration decision carries a frozen
    // refusal code; NO availability claim).
    channel: "whatsapp",
    account: "synthetic-unknown-account@s.whatsapp.net",
    sender: "synthetic-unknown-sender@s.whatsapp.net",
    conversation: "synthetic-unknown-dm@s.whatsapp.net",
    isGroup: false,
  },
];

/** The synthetic host policy (EXPLICIT rows; owner + guest DM + group
 *  admitted; the tool row is admitted ONLY with a live AUTH-06 recheck). */
export const SYNTHETIC_PROOF_POLICY: ChannelPolicy = {
  actionWhitelist: ["chat", "reply", "memory.read", "memory.write", "device.status", "tool:fs.read"],
  privilegedActions: [],
  authorizedRecipients: [
    "synthetic-owner-dm@s.whatsapp.net",
    "synthetic-guest-dm@s.whatsapp.net",
    "synthetic-group-room@g.us",
  ],
  authorizedGroups: ["synthetic-group-room@g.us"],
  authorizedDevices: ["synthetic-device:1@s.whatsapp.net", "synthetic-device:2@s.whatsapp.net"],
  readableMemory: ["oi.synthetic"],
  writableMemory: ["oi.synthetic"],
};

/** The synthetic host-authorized identity set + administration policy. */
export const SYNTHETIC_ADMIN_IDENTITIES: readonly string[] = ["admin"];
export const SYNTHETIC_ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration"],
  privilegedActions: ["administration"],
};

export interface SyntheticProof {
  readonly label: string;
  readonly realPlatformValidation: "NOT_PERFORMED";
  readonly bindings: readonly ChannelBinding[];
  readonly categories: readonly DashboardCategoryProjection[];
}

/** The synthetic projection-time grant rows (five EXACT rows — the
 *  graphical proof of the FIVE presentation states). */
export const SYNTHETIC_PROOF_GRANTS: readonly { readonly deviceId: string; readonly tool: string }[] = [
  { deviceId: "synthetic-device:1@s.whatsapp.net", tool: "fs.read" },
  { deviceId: "synthetic-device:2@s.whatsapp.net", tool: "fs.read" },
  { deviceId: "synthetic-device:3@s.whatsapp.net", tool: "fs.read" },
  { deviceId: "synthetic-device:4@s.whatsapp.net", tool: "fs.read" },
  { deviceId: "synthetic-device:5@s.whatsapp.net", tool: "fs.read" },
];

/** The LIVE grants the synthetic state context confirms: device1 (online +
 *  trusted => EFFETTIVAMENTE DISPONIBILI), device4 (OFFLINE => CAPABILITY
 *  TEMPORANEAMENTE INDISPONIBILI), device5 (untrusted => SUBORDINATI AD
 *  APPROVAZIONE). Devices 2/3 are NOT live => REVOCATI (AUTH-06). */
export const SYNTHETIC_STATE_GRANTS: readonly { readonly deviceId: string; readonly tool: string }[] = [
  SYNTHETIC_PROOF_GRANTS[0],
  SYNTHETIC_PROOF_GRANTS[3],
  SYNTHETIC_PROOF_GRANTS[4],
];

export const SYNTHETIC_STATE_CTX: PermissionStateContext = {
  liveGrants: SYNTHETIC_STATE_GRANTS,
  offlineDevices: ["synthetic-device:4@s.whatsapp.net"],
  trustedDevices: ["synthetic-device:1@s.whatsapp.net"],
};

/** Project the SYNTHETIC proof block (pure; no network; no WhatsApp client;
 *  confers NO privileges — contract §0.6). The block demonstrates ALL FIVE
 *  presentation states (REV-G-001-56 §5):
 *   - device1 grant (live + online + trusted) => EFFETTIVAMENTE DISPONIBILI
 *   - device4 grant (live but OFFLINE) => CAPABILITY TEMPORANEAMENTE INDISPONIBILI
 *   - device5 grant (live but UNTRUSTED) => SUBORDINATI AD APPROVAZIONE
 *   - device2/3 grants (NOT live) => REVOCATI (AUTH-06)
 *   - the unknown contact's rows (frozen refusal codes) => ASSEGNATI */
export function projectSyntheticProof(): SyntheticProof {
  const revalidate = (deviceId: string, tool: string) =>
    SYNTHETIC_STATE_GRANTS.some((g) => g.deviceId === deviceId && g.tool === tool)
      ? { authorized: true }
      : { authorized: false, reason: "grant revoked or not found at dispatch time (AUTH-06)" };
  const cats: Record<string, DashboardRow[]> = {};
  for (const binding of SYNTHETIC_FIXTURE_BINDINGS) {
    for (const cat of projectBindingCategories(
      binding,
      SYNTHETIC_PROOF_POLICY,
      ["oi.synthetic"],
      ["status"],
      {
        bindings: [],
        grants: SYNTHETIC_PROOF_GRANTS,
        revalidate,
        hostAuthorizedIdentities: SYNTHETIC_ADMIN_IDENTITIES,
        administrationPolicy: SYNTHETIC_ADMIN_POLICY,
        operatorPrincipalId: "admin",
      },
    )) {
      cats[cat.id] = [...(cats[cat.id] ?? []), ...cat.rows];
    }
  }
  cats.administration = projectAdministration("admin", SYNTHETIC_ADMIN_IDENTITIES, SYNTHETIC_ADMIN_POLICY);
  const categories = DASHBOARD_CATEGORIES.map((id) =>
    withStates({ id, label: DASHBOARD_CATEGORY_LABELS[id], rows: cats[id] ?? [] }, SYNTHETIC_STATE_CTX),
  );
  return {
    label: SYNTHETIC_PROOF_LABEL,
    realPlatformValidation: "NOT_PERFORMED",
    bindings: SYNTHETIC_FIXTURE_BINDINGS,
    categories,
  };
}
