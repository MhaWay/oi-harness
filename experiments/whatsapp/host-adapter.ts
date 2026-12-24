/**
 * G001-P16-C (HC-02/HC-03) — WHATSAPP QR-BRIDGE HOST TURN-BINDING
 * ADAPTER (EXPERIMENTAL, OFFLINE). The host-side bridge that:
 *
 *  1. builds the HOST-VERIFIED ChannelBinding per inbound event —
 *     identity fields (account / conversation / sender / isGroup /
 *     device) come ONLY from host-verified transport metadata, NEVER
 *     from message content, names, mentions, quoted messages or model
 *     output; `isGroup` is an EXPLICIT host-verified boolean and is
 *     NEVER inferred from JID shape by the host layer;
 *  2. projects it through the FROZEN projection helper
 *     (experiments/whatsapp/session-projection.ts — read-only) and
 *     REFUSES fail-closed on any projection error;
 *  3. enforces PRIVATE-ONLY host ingress (WA-07/E-N05; WA-02/E-CE06):
 *     group / public / unknown conversation kinds are REFUSED at the
 *     host ingress with explicit structured refusal codes;
 *  4. dispatches the turn through the REAL governed gateway: the
 *     P16-A gate (GatewayConfig.p16GovernedConversationScoping) is
 *     ENABLED with `bindingFor` supplied by THIS adapter as the
 *     per-event binding source, and the turn rides the authenticated
 *     chat.send governed RPC — the SAME shared seam
 *     (Gateway.#runGovernedConversationalTurn) the channel governedTurn
 *     hook rides. NO second cognitive runtime / execution kernel /
 *     message broker / second IAM is built.
 *
 * BOTH dispatch gates remain required (HC-03): the bridge's canUse
 * grants gate (the bridge re-reads grants() at every admission; the
 * adapter's grantGate hook re-checks it at dispatch — deny-by-default:
 * no tool: rows => every canUse refuses) AND the gateway AUTH-06 live
 * dispatch gate (never relaxed by this adapter).
 *
 * Sanitized audit: every dispatch / refusal is recorded with an
 * explicit code and an allow-listed field set ONLY — NO credentials,
 * NO QR payloads, NO raw message content beyond what the governed
 * audit already carries.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. EXPERIMENTAL ONLY — never imported
 * by the gateway production path.
 */

import { projectBridgeSession, BridgeProjectionError } from "./session-projection.ts";
import type { ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";

// --------------------------------------------------------------------------
// Structured refusal codes (fail closed everywhere; every refusal has
// an explicit code — no silent fallback to any legacy/unscoped path)
// --------------------------------------------------------------------------

export const HOST_REFUSAL_CODES = {
  /** Identity fields absent / non-verified / isGroup not an explicit boolean. */
  IDENTITY_NOT_VERIFIED: "P16C-HOST-IDENTITY-NOT-VERIFIED",
  /** Group kind refused at host ingress (private-only; WA-07/E-N05). */
  KIND_GROUP_REFUSED: "P16C-HOST-KIND-GROUP-REFUSED",
  /** Public kind refused at host ingress. */
  KIND_PUBLIC_REFUSED: "P16C-HOST-KIND-PUBLIC-REFUSED",
  /** Unknown kind refused at host ingress. */
  KIND_UNKNOWN_REFUSED: "P16C-HOST-KIND-UNKNOWN-REFUSED",
  /** kind / isGroup inconsistency (the explicit boolean disagrees). */
  KIND_INCONSISTENT: "P16C-HOST-KIND-INCONSISTENT",
  /** The frozen projection refused the binding (fail closed). */
  PROJECTION_REFUSED: "P16C-HOST-PROJECTION-REFUSED",
  /** The bridge grants gate refused (deny-by-default; HC-03). */
  CANUSE_DENIED: "P16C-HOST-CANUSE-DENIED",
  /** The gateway refused: the gate is enabled but NO binding source exists. */
  NO_BINDING_SOURCE: "P16C-GATE-NO-BINDING-SOURCE",
  /** The gateway refused: the binding is UNRESOLVABLE for the principal. */
  UNRESOLVED_BINDING: "P16C-GATE-UNRESOLVED-BINDING",
  /** The gateway refused: the P16-A mandatory reservation (requested
   *  principal != derivePrincipal(binding) and no association). */
  PRINCIPAL_MISMATCH: "P16C-GATE-PRINCIPAL-MISMATCH",
  /** The gateway refused: the scope is revoked — TERMINAL. */
  REVOKED_TERMINAL: "P16C-GATE-REVOKED-TERMINAL",
  /** The gateway refused: conversation-kind inconsistency. */
  GATE_KIND_INCONSISTENT: "P16C-GATE-KIND-INCONSISTENT",
  /** Any other governed refusal (explicit; never smoothed). */
  GOVERNED_REFUSED: "P16C-GATE-REFUSED",
  /** The governed dispatch itself failed (explicit; never smoothed). */
  DISPATCH_FAILED: "P16C-DISPATCH-FAILED",
} as const;

// --------------------------------------------------------------------------
// The host-verified ingress event (transport metadata ONLY)
// --------------------------------------------------------------------------

/** One inbound event AS SEEN BY THE HOST TRANSPORT. Every identity
 *  field is HOST-VERIFIED transport metadata (the bridge derives
 *  sender/chat only from transport metadata — frozen D-06); `text` is
 *  UNTRUSTED data and NEVER contributes to identity. */
export interface HostIngressEvent {
  /** The linked (pinned) account JID — host transport metadata. */
  account: string;
  /** The conversation JID (remoteJid) — host transport metadata. */
  chat: string;
  /** The AUTHENTICATED sender — host transport metadata. */
  sender: string;
  /** The authenticated device id (when the channel carries one). */
  device?: string;
  /** EXPLICIT host-verified boolean — NEVER inferred from JID shape. */
  isGroup: boolean;
  /** The host-verified conversation kind. ONLY "private" is admitted
   *  (WA-07/E-N05 private-only); "group" / "public" / "unknown" and
   *  anything else are REFUSED at host ingress. */
  conversationKind: string;
  /** UNTRUSTED text (never identity). */
  text: string;
  /** The transport event identity (audit correlation only). */
  eventId: string;
}

// --------------------------------------------------------------------------
// Sanitized audit (HC-05.4): allow-listed fields ONLY
// --------------------------------------------------------------------------

/** The sanitized host audit. Records carry an allow-listed field set
 *  (seq / op / code / principalId / sessionKey / eventId) — NO
 *  credentials, NO QR payloads, NO raw message content. Records are
 *  ORDERED (strictly increasing seq). */
export interface HostAuditRecord {
  seq: number;
  op: "dispatch" | "admitted" | "refusal" | "revocation";
  code: string;
  principalId?: string;
  sessionKey?: string;
  eventId?: string;
}

export function createHostAudit(): {
  records: HostAuditRecord[];
  note(op: HostAuditRecord["op"], code: string, fields?: { principalId?: string; sessionKey?: string; eventId?: string }): HostAuditRecord;
} {
  const records: HostAuditRecord[] = [];
  let seq = 0;
  return {
    records,
    note(op, code, fields) {
      const rec: HostAuditRecord = { seq: ++seq, op, code };
      // ALLOW-LIST: only these optional fields are ever recorded.
      if (fields && typeof fields.principalId === "string") rec.principalId = fields.principalId;
      if (fields && typeof fields.sessionKey === "string") rec.sessionKey = fields.sessionKey;
      if (fields && typeof fields.eventId === "string") rec.eventId = fields.eventId;
      records.push(rec);
      return rec;
    },
  };
}

// --------------------------------------------------------------------------
// The host adapter
// --------------------------------------------------------------------------

export interface HostAdapterOptions {
  /** The runtime-authenticated host principal the governed RPC carries
   *  (the admin token context => "admin"). The binding source serves
   *  ONLY this principal — any other requested principal REFUSES. */
  hostPrincipal: string;
  /** The sanitized audit sink. */
  audit: ReturnType<typeof createHostAudit>;
  /** The bridge grants-gate re-check at dispatch (the bridge's
   *  canUse/allows family — deny-by-default). ABSENT => the bridge's
   *  own admission already gated (the bridge re-reads grants() at
   *  every admission). */
  grantGate?: () => boolean;
}

export interface HostDispatchResult {
  ok: boolean;
  code?: string;
  reason?: string;
  reply?: string;
  /** The projected session key (the byte-compatible bridge key). */
  sessionKey?: string;
}

/** Create the host turn-binding adapter. `sendGoverned(message)` is the
 *  REAL governed dispatch surface supplied by the rig: the authenticated
 *  chat.send RPC (governed:true) on the REAL Gateway — the SAME shared
 *  seam (#runGovernedConversationalTurn) the channel governedTurn hook
 *  rides. NO second runtime. */
export function createHostAdapter(opts: HostAdapterOptions, sendGoverned: (message: string) => Promise<string>): {
  /** The per-event binding source for the P16-A gate's `bindingFor`. */
  bindingFor(req: { principalId: string; bindingChannelId?: string; channelKind?: string }): ChannelBinding | undefined;
  /** Arm the current event's host-verified binding (per event). */
  arm(binding: ChannelBinding): void;
  /** Disarm (per-event source; a dispatch without an armed binding
   *  leaves the source UNRESOLVABLE => the gateway REFUSES). */
  disarm(): void;
  /** Dispatch ONE inbound event through the host ingress. */
  dispatch(event: HostIngressEvent): Promise<HostDispatchResult>;
} {
  let armed: ChannelBinding | undefined;
  let armedFor: string | undefined;

  const bindingFor = (req: { principalId: string; bindingChannelId?: string; channelKind?: string }): ChannelBinding | undefined => {
    // The per-event source serves ONLY the runtime-authenticated host
    // principal; anything else is UNRESOLVABLE (fail closed).
    if (!req || req.principalId !== opts.hostPrincipal) return undefined;
    return armed;
  };

  const dispatch = async (event: HostIngressEvent): Promise<HostDispatchResult> => {
    const ev = event as Partial<HostIngressEvent> | undefined;
    // ---- (1) host-verified identity (transport metadata ONLY) ----
    if (!ev || typeof ev.account !== "string" || !ev.account
      || typeof ev.chat !== "string" || !ev.chat
      || typeof ev.sender !== "string" || !ev.sender
      || typeof ev.isGroup !== "boolean"
      || typeof ev.conversationKind !== "string"
      || typeof ev.text !== "string") {
      opts.audit.note("refusal", HOST_REFUSAL_CODES.IDENTITY_NOT_VERIFIED, { eventId: typeof ev?.eventId === "string" ? ev.eventId : undefined });
      return { ok: false, code: HOST_REFUSAL_CODES.IDENTITY_NOT_VERIFIED, reason: "host-verified identity fields are REQUIRED (account/chat/sender non-empty, isGroup an EXPLICIT boolean, conversationKind present; NEVER inferred from JID shape or message content)" };
    }
    // ---- (2) PRIVATE-ONLY host ingress (WA-07/E-N05; WA-02/E-CE06) ----
    if (ev.conversationKind === "group") {
      opts.audit.note("refusal", HOST_REFUSAL_CODES.KIND_GROUP_REFUSED, { eventId: ev.eventId });
      return { ok: false, code: HOST_REFUSAL_CODES.KIND_GROUP_REFUSED, reason: "group conversation kind is REFUSED at host ingress (private-only; WA-07/E-N05)" };
    }
    if (ev.conversationKind === "public") {
      opts.audit.note("refusal", HOST_REFUSAL_CODES.KIND_PUBLIC_REFUSED, { eventId: ev.eventId });
      return { ok: false, code: HOST_REFUSAL_CODES.KIND_PUBLIC_REFUSED, reason: "public conversation kind is REFUSED at host ingress" };
    }
    if (ev.conversationKind !== "private") {
      opts.audit.note("refusal", HOST_REFUSAL_CODES.KIND_UNKNOWN_REFUSED, { eventId: ev.eventId });
      return { ok: false, code: HOST_REFUSAL_CODES.KIND_UNKNOWN_REFUSED, reason: "unknown conversation kind is REFUSED at host ingress (only the explicit private kind is admitted)" };
    }
    if (ev.isGroup !== false) {
      // The explicit host-verified boolean disagrees with the private
      // kind => INCONSISTENT (fail closed; never reconciled by guessing).
      opts.audit.note("refusal", HOST_REFUSAL_CODES.KIND_INCONSISTENT, { eventId: ev.eventId });
      return { ok: false, code: HOST_REFUSAL_CODES.KIND_INCONSISTENT, reason: "the host-verified isGroup boolean disagrees with the private conversation kind (fail closed)" };
    }
    // ---- (3) the bridge grants gate (HC-03: BOTH gates required) ----
    if (opts.grantGate && !opts.grantGate()) {
      opts.audit.note("refusal", HOST_REFUSAL_CODES.CANUSE_DENIED, { eventId: ev.eventId });
      return { ok: false, code: HOST_REFUSAL_CODES.CANUSE_DENIED, reason: "the bridge grants gate refused the dispatch (deny-by-default; no silent fallback)" };
    }
    // ---- (4) the FROZEN projection (fail closed) ----
    const binding: ChannelBinding = {
      channel: "whatsapp",
      account: ev.account,
      conversation: ev.chat,
      sender: ev.sender,
      isGroup: ev.isGroup,
      ...(ev.device !== undefined ? { device: ev.device } : {}),
    };
    let projection;
    try {
      projection = projectBridgeSession(binding);
    } catch (err) {
      const reason = err instanceof BridgeProjectionError ? String(err.message) : String(err);
      opts.audit.note("refusal", HOST_REFUSAL_CODES.PROJECTION_REFUSED, { eventId: ev.eventId });
      return { ok: false, code: HOST_REFUSAL_CODES.PROJECTION_REFUSED, reason };
    }
    // ---- (5) dispatch through the REAL governed gateway ----
    armed = projection.binding;
    armedFor = opts.hostPrincipal;
    opts.audit.note("dispatch", "P16C-DISPATCH-ATTEMPTED", { principalId: opts.hostPrincipal, sessionKey: projection.session, eventId: ev.eventId });
    try {
      const reply = await sendGoverned(ev.text);
      opts.audit.note("admitted", "P16C-DISPATCH-ADMITTED", { principalId: opts.hostPrincipal, sessionKey: projection.session, eventId: ev.eventId });
      return { ok: true, reply, sessionKey: projection.session };
    } catch (err) {
      const reason = String(err instanceof Error ? err.message : err);
      const code = mapGovernedRefusal(reason);
      opts.audit.note("refusal", code, { principalId: opts.hostPrincipal, sessionKey: projection.session, eventId: ev.eventId });
      return { ok: false, code, reason };
    } finally {
      // The per-event source is DISARMED after every dispatch: a
      // stale binding is NEVER served to a later principal.
      armed = undefined;
      armedFor = undefined;
    }
  };

  return { bindingFor, arm: (b) => { armed = b; armedFor = opts.hostPrincipal; }, disarm: () => { armed = undefined; armedFor = undefined; }, dispatch };
}

/** Map a governed refusal reason to the explicit structured host code
 *  (every refusal keeps its explicit code — no silent fallback). */
function mapGovernedRefusal(reason: string): string {
  if (/NO host-verified binding source is configured/.test(reason)) return HOST_REFUSAL_CODES.NO_BINDING_SOURCE;
  if (/UNRESOLVABLE/.test(reason)) return HOST_REFUSAL_CODES.UNRESOLVED_BINDING;
  if (/does NOT coincide/.test(reason)) return HOST_REFUSAL_CODES.PRINCIPAL_MISMATCH;
  if (/REVOKED/.test(reason)) return HOST_REFUSAL_CODES.REVOKED_TERMINAL;
  if (/conversation kind/.test(reason)) return HOST_REFUSAL_CODES.GATE_KIND_INCONSISTENT;
  return HOST_REFUSAL_CODES.GOVERNED_REFUSED;
}
