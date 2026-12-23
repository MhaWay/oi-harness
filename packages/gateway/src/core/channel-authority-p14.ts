/**
 * P14-D — channel compatibility contract (opt-in; gating/presentation only).
 *
 * Binds the session principal and effective authority to TRUSTED channel
 * metadata — the AUTHENTICATED SENDER established by the channel adapter — and
 * NEVER to message content. A message that claims an identity or a permission
 * grants nothing: authority flows from the authenticated transport identity,
 * the conversation/group, and the associated device.
 *
 * Invariants (presentation/gating only; the dispatch gate AUTH-06 and the
 * grants store remain the enforcement points):
 *  - the principal is derived from the authenticated sender, NOT the message body;
 *  - per-user memory separation: memory keys are scoped per principal, so one
 *    user's memory is never readable/writable under another user's scope;
 *  - per-action whitelist: an action is admissible only if the channel/
 *    conversation whitelist admits it;
 *  - authorized recipients: an action's recipients must be authorized;
 *  - conversation + group + associated device are part of the channel identity.
 *
 * WhatsApp compatibility: the contract is channel-agnostic. The WhatsApp QR
 * scoped-access workstream is SEPARATE; its adapter would supply the
 * ChannelIdentity below. It is NOT merged here and NO real communication is
 * performed by this module.
 */

/** Trusted channel identity (supplied by the channel adapter from AUTH metadata). */
export interface ChannelIdentity {
  /** Authenticated sender id (from channel authentication, NOT message body). */
  readonly authenticatedSender: string;
  /** Conversation id. */
  readonly conversation: string;
  /** Group id when the conversation is a group. */
  readonly group?: string;
  /** Associated device id (device binding from the channel). */
  readonly device?: string;
}

/** An action request to be gated for this channel/conversation. */
export interface ChannelActionRequest {
  readonly action: string;
  readonly principalId: string;
  readonly recipients?: readonly string[];
}

/** Per-action whitelist + authorized recipients for a channel/conversation. */
export interface ChannelPolicy {
  /** Actions admissible here (undefined = no whitelist constraint). */
  readonly actionWhitelist?: readonly string[];
  /** Recipients authorized to receive actions (undefined = no restriction). */
  readonly authorizedRecipients?: readonly string[];
}

/** Derive the principal id from the AUTHENTICATED sender (never message content). */
export function derivePrincipal(identity: ChannelIdentity): string {
  return `principal:${identity.authenticatedSender}`;
}

/** Whether an action is admissible under the per-action whitelist. */
export function isActionAdmissible(req: ChannelActionRequest, policy: ChannelPolicy): boolean {
  if (policy.actionWhitelist && !policy.actionWhitelist.includes(req.action)) return false;
  return true;
}

/** Whether an action's recipients are all authorized (conservative when restricted). */
export function areRecipientsAuthorized(req: ChannelActionRequest, policy: ChannelPolicy): boolean {
  if (!policy.authorizedRecipients) return true;
  if (!req.recipients || req.recipients.length === 0) return false;
  return req.recipients.every((r) => policy.authorizedRecipients!.includes(r));
}

/**
 * Per-user memory scope key: memory is separated per principal. The same
 * namespace under different principals yields different keys (no cross-user
 * memory disclosure).
 */
export function memoryScopeKey(principalId: string, namespace: string): string {
  return `${principalId}::${namespace}`;
}

/** Full channel gate: admissible = whitelist AND recipients both satisfied. */
export function evaluateChannelAction(
  req: ChannelActionRequest,
  policy: ChannelPolicy,
): { admissible: boolean; reason: string } {
  if (!isActionAdmissible(req, policy)) {
    return { admissible: false, reason: `action '${req.action}' not in the channel/conversation whitelist` };
  }
  if (!areRecipientsAuthorized(req, policy)) {
    return { admissible: false, reason: "recipients are not authorized for this action" };
  }
  return { admissible: true, reason: "admissible under channel policy (dispatch gate AUTH-06 still applies)" };
}
