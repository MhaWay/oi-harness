// ============================================================================
// p18-ingress-seam.ts — P18-R01 (REV-G-001-68) — the P18 IDENTITY LAYER
// WIRED INTO THE GATEWAY INGRESS (P18-BC01, P0).
//
// OBJECTIVE: a message that arrives on the WhatsApp transport boundary is
// routed through the P18 identity hierarchy — the FROZEN channel-authority
// primitives + the EXISTING P17 authoritative policy store — BEFORE any
// cognitive acquisition, and the governed reply is delivered back on the
// SAME transport boundary. This is the wiring the rework identified as
// MISSING: the identity layer is no longer a standalone evaluator; it is
// the GATEWAY INGRESS.
//
// THE CONTROLLED DOUBLE REPLACES ONLY TWO BOUNDARIES:
//   - the WhatsApp transport boundary (the controlled transport double);
//   - the cognitive provider (the controlled provider double).
// EVERYTHING ELSE crosses the ACTUAL primitives: the FROZEN
// channel-authority evaluation (derivePrincipal / conversationScope /
// evaluateChannelAction via the governed dispatch path), the EXISTING
// P17AdminPolicyStore CAS (the authoritative grant / revocation state),
// the LIVE document reader (re-read on EVERY evaluation — NO cache), and
// the EXISTING governed conversational turn. NO second IAM. NO second
// execution kernel. NO second cognitive runtime. NO message broker.
//
// SEAM PATTERN (the P14/P15/P16/P17/P18 discipline):
//   - OPT-IN: the Gateway composes this seam ONLY behind the explicit
//     `whatsappIngress` opt-in (gateway.ts). ABSENT => the production
//     baseline is BYTE-IDENTICAL (no ingress seam is composed; the
//     transport events are never acquired; zero behaviour change).
//   - PRESENT => additive, reversible, fail-closed: an UNRESOLVABLE
//     identity / an ABSENT / unreadable / EXPIRED policy / a revoked
//     principal => an EXPLICIT refusal BEFORE cognitive acquisition
//     (absence NEVER degrades to allow).
//
// THE INDEPENDENT COUNTERS (directly observed; NEVER vacuous):
//   - acquisitions: EVERY event the ingress ACQUIRES (transport receipt).
//   - admittedTurns: the events that resolve an ACTIVE authority and are
//     forwarded to the governed turn.
//   - deliveries: the governed replies delivered back on the transport.
//   - refusals: the EXPLICIT pre-cognitive refusals (E001 / unknown /
//     revoked / no active policy).
//
// NO manual reinjection: the seam's policy view is a LIVE getter over the
// SAME authoritative P17 document the administration service writes through
// the CAS — a concession / a revocation between turns is honoured at the
// NEXT evaluation, NEVER cached, NEVER re-injected by the fixture.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
// ============================================================================

import { derivePrincipal, conversationScope } from "./core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy, PrincipalAssociation } from "./core/channel-authority-p14.ts";
import { P17AdminPolicyStore } from "./p17-admin-store.ts";
import type { P17PolicyDocument } from "./p17-admin-store.ts";
import { p17LiveDocumentReader, p17GovernedChannelSeam } from "./p17-runtime-seam.ts";
import type { P17GovernedChannelSeam } from "./p17-runtime-seam.ts";

export const P18_INGRESS_CODES = {
  E001_GROUP_REFUSED: "P18-INGRESS-E001-GROUP-REFUSED",
  E001_PUBLIC_REFUSED: "P18-INGRESS-E001-PUBLIC-REFUSED",
  E001_UNKNOWN_REFUSED: "P18-INGRESS-E001-UNKNOWN-REFUSED",
  NO_ACTIVE_AUTHORITY: "P18-INGRESS-NO-ACTIVE-AUTHORITY",
  TURN_REFUSED: "P18-INGRESS-TURN-REFUSED",
  DELIVERY_FAILED: "P18-INGRESS-DELIVERY-FAILED",
} as const;

export const P18_INGRESS_ROLES = {
  OWNER: "owner",
  COLLABORATOR: "collaborator",
  CONTACT: "contact",
  UNKNOWN: "unknown",
  REVOKED: "revoked",
} as const;
export type P18IngressRole = (typeof P18_INGRESS_ROLES)[keyof typeof P18_INGRESS_ROLES];

export interface P18IngressEvent {
  eventId: string;
  sender: string;
  chat: string;
  text: string;
  isGroup: boolean;
  conversationKind: string;
}

export interface P18IngressOutcome {
  ok: boolean;
  code?: string;
  reason?: string;
  principalId?: string;
  role?: P18IngressRole;
  conversationScope?: string;
  text?: string;
}

export interface P18IngressCounters {
  acquisitions: number;
  admittedTurns: number;
  deliveries: number;
  refusals: number;
}

export interface P18IngressSeamOptions {
  account: string;
  ownerSender: string;
  ownerPolicy: ChannelPolicy;
  policyDataDir: string;
  associations?: readonly PrincipalAssociation[];
  actionContracts?: Readonly<Record<string, { requiresRecipient?: boolean; actionClass?: "communication" | "memory_read" | "memory_write" | "other"; memoryNamespace?: string }>>;
  runGovernedTurn: (input: { principalId: string; message: string; channelSeam: P17GovernedChannelSeam }) => Promise<{ text: string }>;
  deliver: (rec: { sendId: string; missionId: string; body: string }) => { ok: boolean; code?: string; reason?: string };
  now?: () => number;
}

interface P18IngressResolution {
  principalId: string;
  conversationScope: string;
  role: P18IngressRole;
  policy: ChannelPolicy | undefined;
  code: string;
}

export function p18IngressResolve(opts: P18IngressSeamOptions, binding: ChannelBinding, readDocument: () => P17PolicyDocument, now: () => number): P18IngressResolution {
  const principalId = derivePrincipal(binding);
  const scope = conversationScope(binding);
  if (typeof opts.ownerSender === "string" && opts.ownerSender.length > 0 && binding.sender === opts.ownerSender) {
    return { principalId, conversationScope: scope, role: P18_INGRESS_ROLES.OWNER, policy: opts.ownerPolicy, code: "P18-INGRESS-OWNER-AUTHORITY-FROM-BINDING" };
  }
  let doc: P17PolicyDocument;
  try {
    doc = readDocument();
  } catch {
    return { principalId, conversationScope: scope, role: P18_INGRESS_ROLES.UNKNOWN, policy: undefined, code: P18_INGRESS_CODES.NO_ACTIVE_AUTHORITY };
  }
  const entry = P17AdminPolicyStore.findByPrincipal(doc, principalId);
  if (entry && P17AdminPolicyStore.isActive(entry, now())) {
    if (entry.profile === "admin" || entry.profile === "operator") {
      return { principalId, conversationScope: scope, role: P18_INGRESS_ROLES.COLLABORATOR, policy: entry.policy, code: "P18-INGRESS-COLLABORATOR-EXPLICIT-POLICY" };
    }
    if (entry.profile === "contact") {
      return { principalId, conversationScope: scope, role: P18_INGRESS_ROLES.CONTACT, policy: entry.policy, code: "P18-INGRESS-CONTACT-WHITELIST-LIMITED" };
    }
  }
  const role = entry !== undefined ? P18_INGRESS_ROLES.REVOKED : P18_INGRESS_ROLES.UNKNOWN;
  return { principalId, conversationScope: scope, role, policy: undefined, code: P18_INGRESS_CODES.NO_ACTIVE_AUTHORITY };
}

export interface P18IngressSeam {
  ingest(event: P18IngressEvent): Promise<P18IngressOutcome>;
  counters(): P18IngressCounters;
  bindingFor(event: P18IngressEvent): ChannelBinding;
}

export function createP18IngressSeam(opts: P18IngressSeamOptions): P18IngressSeam {
  if (!opts || typeof opts !== "object") throw new Error("p18-ingress-seam requires an options object");
  if (typeof opts.runGovernedTurn !== "function") throw new Error("p18-ingress-seam requires a runGovernedTurn function");
  if (typeof opts.deliver !== "function") throw new Error("p18-ingress-seam requires a deliver function");
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const readDocument = p17LiveDocumentReader(opts.policyDataDir);
  const counters: P18IngressCounters = { acquisitions: 0, admittedTurns: 0, deliveries: 0, refusals: 0 };

  const bindingFor = (event: P18IngressEvent): ChannelBinding => ({
    channel: "whatsapp",
    account: opts.account,
    conversation: event.chat,
    sender: event.sender,
    isGroup: false,
  });

  const refuse = (code: string, reason: string, principalId?: string, role?: P18IngressRole, scope?: string): P18IngressOutcome => {
    counters.refusals += 1;
    return { ok: false, code, reason, ...(principalId !== undefined ? { principalId } : {}), ...(role !== undefined ? { role } : {}), ...(scope !== undefined ? { conversationScope: scope } : {}) };
  };

  return {
    bindingFor,

    async ingest(event: P18IngressEvent): Promise<P18IngressOutcome> {
      counters.acquisitions += 1;
      const ev = event as Partial<P18IngressEvent> | undefined;
      if (!ev || typeof ev.eventId !== "string" || !ev.eventId || typeof ev.sender !== "string" || !ev.sender
        || typeof ev.chat !== "string" || !ev.chat || typeof ev.isGroup !== "boolean" || typeof ev.conversationKind !== "string" || typeof ev.text !== "string") {
        return refuse(P18_INGRESS_CODES.E001_UNKNOWN_REFUSED, "host-verified identity fields are REQUIRED (fail closed)");
      }
      if (ev.isGroup === true || ev.conversationKind === "group") {
        return refuse(P18_INGRESS_CODES.E001_GROUP_REFUSED, "group conversation kind is REFUSED at ingress (E001 FROZEN; private-only)");
      }
      if (ev.conversationKind === "public") {
        return refuse(P18_INGRESS_CODES.E001_PUBLIC_REFUSED, "public conversation kind is REFUSED at ingress (E001 FROZEN)");
      }
      if (ev.conversationKind !== "private") {
        return refuse(P18_INGRESS_CODES.E001_UNKNOWN_REFUSED, "unknown conversation kind is REFUSED at ingress (only the explicit private kind is admitted)");
      }
      const binding = bindingFor(ev);
      const resolution = p18IngressResolve(opts, binding, readDocument, now);
      if (resolution.policy === undefined) {
        return refuse(P18_INGRESS_CODES.NO_ACTIVE_AUTHORITY, "the sender resolves NO active authority — the turn is REFUSED BEFORE cognitive acquisition (fail closed)", resolution.principalId, resolution.role, resolution.conversationScope);
      }
      counters.admittedTurns += 1;
      const channelSeam = p17GovernedChannelSeam({
        readDocument,
        binding,
        ...(opts.associations !== undefined ? { associations: opts.associations } : {}),
        ...(opts.actionContracts !== undefined ? { actionContracts: opts.actionContracts } : {}),
      });
      let result: { text: string };
      try {
        result = await opts.runGovernedTurn({ principalId: resolution.principalId, message: ev.text, channelSeam });
      } catch (err) {
        return refuse(P18_INGRESS_CODES.TURN_REFUSED, "the governed turn refused: " + String(err instanceof Error ? err.message : err), resolution.principalId, resolution.role, resolution.conversationScope);
      }
      const sendId = "w21-send-" + ev.eventId;
      const dl = opts.deliver({ sendId, missionId: ev.eventId, body: String(result?.text ?? "") });
      if (!dl.ok) {
        return refuse(P18_INGRESS_CODES.DELIVERY_FAILED, "the delivery back on the transport failed: " + String(dl.reason ?? dl.code ?? "unknown"), resolution.principalId, resolution.role, resolution.conversationScope);
      }
      counters.deliveries += 1;
      return { ok: true, code: resolution.code, principalId: resolution.principalId, role: resolution.role, conversationScope: resolution.conversationScope, text: String(result?.text ?? "") };
    },

    counters(): P18IngressCounters { return { ...counters }; },
  };
}
