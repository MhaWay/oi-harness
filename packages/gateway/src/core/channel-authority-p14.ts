/**
 * P14-D (R04 rework) — channel authority and memory separation contract
 * (opt-in; gating/presentation only).
 *
 * BC04: authority must be derived from HOST-VERIFIED bindings — NOT from a
 * raw textual sender identity that could come from different channels,
 * associated accounts, or conversations. The entities are SEPARATED:
 *
 *  | Entity             | Responsibility                          |
 *  |--------------------|-----------------------------------------|
 *  | Principal          | authenticated, canonicalized identity  |
 *  | Channel binding    | channel + associated account           |
 *  | Conversation scope | private chat or group                 |
 *  | Device binding     | authenticated device                  |
 *  | Recipient scope    | authorized recipients                 |
 *  | Action scope       | permitted operations                  |
 *  | Memory scope       | readable/writable information         |
 *
 * Invariants (gating/presentation only; the dispatch gate AUTH-06 and the
 * grants store remain the enforcement points):
 *  - A ChannelBinding is built by the channel adapter from HOST-VERIFIED
 *    transport/authentication metadata — NEVER from message content or model
 *    output. A message that claims an identity or a permission grants nothing.
 *  - The principal is derived from the canonicalized (channel, account) pair:
 *    the same textual identity on two different channels NEVER collapses into
 *    one principal.
 *  - Two identities belonging to the same person share memory/authorizations
 *    ONLY through an explicit, host-verified association
 *    (PrincipalAssociation). No association => no sharing.
 *  - Memory scopes are context-bound: private-chat keys and group keys are
 *    structurally distinct, so private memory is NEVER reachable in a group
 *    context.
 *  - Group conversations must be EXPLICITLY authorized; an authorized group
 *    does NOT grant its sender anything the sender's own scope lacks.
 *  - For privileged actions the absence of an applicable policy produces an
 *    EXPLICIT refusal; an absent/unreadable policy fails CLOSED for every
 *    action.
 *
 * Compatibility: the contract is channel-agnostic. A future Baileys/WhatsApp
 * adapter builds ChannelBinding from host-verified transport events; the
 * recipient whitelist required by the owner maps to
 * ChannelPolicy.authorizedRecipients. The WhatsApp QR scoped-access workstream
 * remains SEPARATE (not merged here); this module performs NO real
 * communication.
 */

/**
 * Host-VERIFIED channel binding. Built by the channel adapter from
 * transport/authentication verification — NEVER from message content.
 */
export interface ChannelBinding {
  /** Channel identifier (e.g. "whatsapp", "telegram", "local"). */
  readonly channel: string;
  /** R09 (BC07): the AUTHENTICATED SENDER identity on this channel account
   *  (host-verified — NEVER derived from message content). Two DIFFERENT
   *  senders using the SAME associated account yield DIFFERENT principals
   *  (and therefore different memory/authorisation scopes). Absent => the
   *  binding is account-level (the pre-R09 derivation). */
  readonly sender?: string;
  /** Account on that channel (host-verified), NOT a free-text sender name. */
  readonly account: string;
  /** Conversation id (host-verified). */
  readonly conversation: string;
  /** Private chat or group (host-verified). */
  readonly isGroup: boolean;
  /** Authenticated device id, when the channel has device bindings. */
  readonly device?: string;
}

/**
 * Explicit, host-verified association between principal identities belonging
 * to the same person. WITHOUT an entry here, identities NEVER share memory or
 * authorizations — not even when they are textually identical.
 */
export interface PrincipalAssociation {
  readonly principal: string;
  readonly associated: readonly string[];
}

/** Channel policy: action / recipient / group / device / memory scopes. */
export interface ChannelPolicy {
  /** Actions admissible in this scope (absent or empty => no applicable policy). */
  readonly actionWhitelist?: readonly string[];
  /** Actions that REQUIRE an explicit applicable policy (absence => refusal). */
  readonly privilegedActions?: readonly string[];
  /** Recipients authorized to receive actions (owner whitelist). */
  readonly authorizedRecipients?: readonly string[];
  /** Group conversations explicitly authorized for this principal scope. */
  readonly authorizedGroups?: readonly string[];
  /** Devices bound to this principal (device-binding scope). */
  readonly authorizedDevices?: readonly string[];
  /** Memory namespaces readable in this scope. */
  readonly readableMemory?: readonly string[];
  /** Memory namespaces writable in this scope. */
  readonly writableMemory?: readonly string[];
}

/** An action request to be gated (all identity fields come from the binding). */
export interface ChannelActionRequest {
  readonly binding: ChannelBinding;
  readonly action: string;
  /** R09 (BC07): the TRUSTED action contract from the capability registry
   *  (host-provided — NEVER derived from message content or names alone).
   *  `requiresRecipient`: the action is only meaningful with an explicit
   *  recipient — an absent/empty recipient list is an EXPLICIT refusal.
   *  `actionClass`: the memory/communication class — a memory-class action
   *  REQUIRES a declared namespace (fail-closed otherwise). */
  readonly actionContract?: {
    readonly requiresRecipient?: boolean;
    readonly actionClass?: "communication" | "memory_read" | "memory_write" | "other";
  };
  readonly recipients?: readonly string[];
  /** Requesting device (host-verified); falls back to the binding's device. */
  readonly device?: string;
  /** Memory namespace this action reads/writes (when it touches memory). */
  readonly memoryNamespace?: string;
  /** true when the memory access is a write. */
  readonly memoryWrite?: boolean;
}

/** Explicit refusal codes (every denial states WHY). */
export type ChannelDenial =
  | "policy_unavailable"
  | "no_applicable_policy"
  | "privileged_action_without_applicable_policy"
  | "action_not_allowed"
  | "group_not_authorized"
  | "recipient_whitelist_missing"
  | "recipient_not_authorized"
  | "recipient_required_but_absent"
  | "device_not_authorized"
  | "memory_namespace_not_readable"
  | "memory_namespace_not_writable";

export interface ChannelDecision {
  readonly admitted: boolean;
  readonly principalId: string;
  /** Explicitly associated identities (host-verified links only). */
  readonly associatedIdentities: readonly string[];
  readonly conversationScope: string;
  /** Context-bound memory scope key (present when a namespace was requested). */
  readonly memoryScopeKey?: string;
  readonly privileged: boolean;
  /** Explicit refusal code (present when admitted=false). */
  readonly denial?: ChannelDenial;
  readonly reason: string;
}

function norm(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Principal: the authenticated, canonicalized identity derived from the
 * HOST-VERIFIED binding (channel + account). The same textual identity on
 * different channels yields DIFFERENT principals.
 */
export function derivePrincipal(binding: ChannelBinding): string {
  // R09 (BC07): the AUTHENTICATED SENDER is part of the principal identity
  // whenever the binding carries it — two different senders using the SAME
  // associated account yield DIFFERENT principals (and therefore different
  // conversation/memory scopes). An absent sender keeps the account-level
  // derivation (backward compatible).
  const base = `principal:${norm(binding.channel)}:${norm(binding.account)}`;
  if (typeof binding.sender === "string" && binding.sender.trim().length > 0) {
    return base + ":sender:" + norm(binding.sender);
  }
  return base;
}

/** Explicitly associated identities of this binding's principal (none by default). */
export function resolveAssociatedIdentities(
  binding: ChannelBinding,
  associations: readonly PrincipalAssociation[] = [],
): readonly string[] {
  const p = derivePrincipal(binding);
  const link = associations.find((a) => norm(a.principal) === p);
  return link ? [...link.associated] : [];
}

/**
 * Whether two bindings may share memory/authorizations. TRUE only through an
 * explicit, verified association (or when both bindings ARE the same principal).
 */
export function mayShareIdentities(
  a: ChannelBinding,
  b: ChannelBinding,
  associations: readonly PrincipalAssociation[] = [],
): boolean {
  const pa = derivePrincipal(a);
  const pb = derivePrincipal(b);
  if (pa === pb) return true;
  return (
    resolveAssociatedIdentities(a, associations).includes(pb) ||
    resolveAssociatedIdentities(b, associations).includes(pa)
  );
}

/** Conversation scope: private chat or group, bound to channel + conversation. */
export function conversationScope(binding: ChannelBinding): string {
  return `conv:${norm(binding.channel)}:${norm(binding.conversation)}:${binding.isGroup ? "group" : "private"}`;
}

/**
 * Memory scope key: principal-bound AND context-bound. Private-chat memory
 * and group memory are STRUCTURALLY DISTINCT keys — private memory is NEVER
 * reachable from a group context (BC04).
 */
export function memoryScopeKey(binding: ChannelBinding, namespace: string): string {
  const principal = derivePrincipal(binding);
  const ns = norm(namespace);
  return binding.isGroup
    ? `mem:${principal}:${ns}:group:${norm(binding.channel)}:${norm(binding.conversation)}`
    : `mem:${principal}:${ns}:private:${norm(binding.channel)}:${norm(binding.conversation)}`;
}

/**
 * Full channel gate over host-verified bindings. Fail-closed: an absent or
 * unreadable policy explicitly refuses EVERY action; privileged actions
 * require an explicit applicable policy; groups must be explicitly authorized;
 * recipients, devices and memory namespaces are checked against their scopes.
 * Pure + deterministic. Gating/presentation only (AUTH-06 still enforces).
 */
export function evaluateChannelAction(
  req: ChannelActionRequest,
  policy: ChannelPolicy | undefined,
  associations: readonly PrincipalAssociation[] = [],
): ChannelDecision {
  const { binding } = req;
  const principalId = derivePrincipal(binding);
  const associatedIdentities = resolveAssociatedIdentities(binding, associations);
  const scope = conversationScope(binding);
  const privileged = policy?.privilegedActions?.includes(req.action) ?? false;
  const base = { principalId, associatedIdentities, conversationScope: scope, privileged };

  const deny = (denial: ChannelDenial, reason: string): ChannelDecision => ({
    ...base,
    admitted: false,
    denial,
    reason,
  });

  // Absent/unreadable policy => EXPLICIT fail-closed refusal (BC04).
  if (policy === undefined || policy === null) {
    return deny(
      "policy_unavailable",
      "no applicable channel policy (absent or unreadable) -> EXPLICIT refusal (fail-closed)",
    );
  }

  // Action scope: an applicable, non-empty whitelist is required.
  const whitelist = policy.actionWhitelist;
  if (whitelist === undefined || whitelist.length === 0) {
    return privileged
      ? deny(
          "privileged_action_without_applicable_policy",
          `privileged action '${req.action}' requires an explicit applicable policy; none applies -> EXPLICIT refusal`,
        )
      : deny(
          "no_applicable_policy",
          `no applicable action policy -> EXPLICIT refusal (fail-closed)`,
        );
  }
  if (!whitelist.includes(req.action)) {
    return deny(
      "action_not_allowed",
      `action '${req.action}' not in the action whitelist -> refusal`,
    );
  }

  // Group conversations must be EXPLICITLY authorized. An authorized group
  // never compensates for the sender's own missing permissions.
  if (binding.isGroup) {
    const groups = policy.authorizedGroups;
    if (groups === undefined || !groups.includes(binding.conversation)) {
      return deny(
        "group_not_authorized",
        `group conversation '${binding.conversation}' is not explicitly authorized -> refusal`,
      );
    }
  }

  // R09 (BC07): a TRUSTED-contract recipient-required action with an
  // ABSENT/empty recipient list is an EXPLICIT refusal — the check is no
  // longer skipped for a missing list.
  if (req.actionContract?.requiresRecipient === true && (req.recipients === undefined || req.recipients.length === 0)) {
    return deny(
      "recipient_required_but_absent",
      `action '${req.action}' requires an explicit recipient (trusted contract) but none was supplied -> EXPLICIT refusal`,
    );
  }

  // Recipient scope (owner whitelist).
  if (req.recipients !== undefined && req.recipients.length > 0) {
    const allowed = policy.authorizedRecipients;
    if (allowed === undefined) {
      return deny(
        "recipient_whitelist_missing",
        "recipients requested but the policy carries no recipient whitelist -> EXPLICIT refusal",
      );
    }
    const outside = req.recipients.filter((r) => !allowed.includes(r));
    if (outside.length > 0) {
      return deny(
        "recipient_not_authorized",
        `recipients outside the authorized whitelist: ${outside.join(", ")} -> refusal`,
      );
    }
  }

  // Device binding scope.
  const devices = policy.authorizedDevices;
  if (devices !== undefined) {
    const dev = req.device ?? binding.device;
    if (dev === undefined || !devices.includes(dev)) {
      return deny(
        "device_not_authorized",
        `device '${dev ?? "<none>"}' is not among the authorized device bindings -> refusal`,
      );
    }
  }

  // R09 (BC07): a memory-class action REQUIRES a declared namespace —
  // read/write isolation is fail-closed (no namespace => explicit refusal,
  // never an unscoped memory access).
  const actionClass = req.actionContract?.actionClass;
  if (actionClass === "memory_write" && req.memoryNamespace === undefined) {
    return deny(
      "memory_namespace_not_writable",
      `action '${req.action}' is a memory WRITE (trusted contract) without a declared namespace -> EXPLICIT refusal (fail-closed)`,
    );
  }
  if (actionClass === "memory_read" && req.memoryNamespace === undefined) {
    return deny(
      "memory_namespace_not_readable",
      `action '${req.action}' is a memory READ (trusted contract) without a declared namespace -> EXPLICIT refusal (fail-closed)`,
    );
  }

  // Memory scope: namespace policy + context-bound key.
  let scopeKey: string | undefined;
  if (req.memoryNamespace !== undefined) {
    // R09 (BC07): write-ness is derived from BOTH the explicit memoryWrite
    // flag AND the trusted action class (a memory_write contract IS a
    // write — the classification never depends on the caller remembering
    // to set the flag).
    const isWrite = req.memoryWrite === true || actionClass === "memory_write";
    const allowed = isWrite ? policy.writableMemory : policy.readableMemory;
    if (allowed !== undefined && !allowed.includes(req.memoryNamespace)) {
      return deny(
        isWrite ? "memory_namespace_not_writable" : "memory_namespace_not_readable",
        `memory namespace '${req.memoryNamespace}' is not in the ${isWrite ? "writable" : "readable"} memory scope -> refusal`,
      );
    }
    scopeKey = memoryScopeKey(binding, req.memoryNamespace);
  }

  return {
    ...base,
    admitted: true,
    memoryScopeKey: scopeKey,
    reason:
      "admitted under channel policy (host-verified bindings; dispatch gate AUTH-06 still applies)",
  };
}
