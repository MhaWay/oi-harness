// SPEC-E001 §7 E-N03 / CONTRACT-FREEZE-E001 §3 — Tranche E — LEAD SHARED INTERNAL
// INGRESS SEAM. Adapters NEVER invoke the cognitive runtime directly; they traverse this
// seam, which drives the EXISTING unified governed ingress and maintains, IN ORDER:
//   (1) authenticated principal + CURRENT binding (host-side verified, re-checked here);
//   (2) context resolution + scoped acquisition (scoped surfaces per binding/kind);
//   (3) scheduling + aggregate accounting (D-001) — enforced by the governed path;
//   (4) current authority + effect durability — enforced by the governed path;
//   (5) quiescence + non-downgrade — enforced by the governed path.
// Authority is determined by the RUNTIME, never by message content. The inbound lifecycle
// (E-N04/E-CF03) is S-B's InboundLifecycle riding the EXISTING event log + wake ledger +
// admission; this seam invents NO new state machine, NO second cognitive runtime.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor parameter properties.

import type {
  ChannelIdentityBinding,
  NotificationDelivery,
  PresenceEventNormalizeInput,
} from "@o-harness/core";
import {
  channelTrustDimensions,
  principalFromVerifiedBinding,
  resolveScopedSurfaces,
} from "./ordis-pairing.ts";
import type {
  ChannelAdapterIdentity,
  ChannelConversationDimensions,
  ChannelReplyEvidence,
  InboundLifecycleState,
  NamespacedBindingKey,
} from "./ordis-channel-runtime.ts";

// ============================================================================
// Errors (fail-closed family)
// ============================================================================

export class ChannelIngressSeamError extends Error {}
export class ChannelIngressSeamRefusalError extends ChannelIngressSeamError {}

// ============================================================================
// Ports (minimal structural interfaces the real components satisfy; stubs are
// allowed in tests so the seam's ENFORCEMENT is unit-verifiable, while the
// integrated witness (S-D) wires the REAL components)
// ============================================================================

/** The subset of S-B's InboundLifecycle this seam drives (the real class satisfies
 *  it structurally). */
export interface ChannelIngressLifecyclePort {
  ingest(
    input: PresenceEventNormalizeInput,
    opts?: { onAcknowledge?: (receipt: { eventId: string; duplicate: boolean; acknowledged: boolean }) => void },
  ): { eventId: string; duplicate: boolean; acknowledged: boolean; state: InboundLifecycleState };
  reserveProcessing(
    eventId: string,
    principalId: string,
  ): { claim: { claimState: string }; acquired: boolean; state: InboundLifecycleState };
  runGovernedTurn(eventId: string): Promise<InboundLifecycleState>;
  markResponsePersisted(eventId: string): InboundLifecycleState;
  // E-W02: the kind-appropriate outbound evidence (a conversational
  // reply MUST NOT synthesize the subscription/mission identities the
  // FROZEN NotificationDelivery requires — E-CF04). The
  // NotificationDelivery branch is PRESERVED unchanged.
  observeDelivery(eventId: string, delivery: NotificationDelivery | ChannelReplyEvidence): InboundLifecycleState;
}

/** The binding-resolution port (host-side; S-A / the frozen binding store). */
export interface ChannelIngressBindingPort {
  resolveBinding(key: NamespacedBindingKey): ChannelIdentityBinding | null;
  bindingIsDurable(binding: ChannelIdentityBinding): boolean;
}

/** The outbound-delivery port (adapter-specific; correlates + sends the reply). */
export interface ChannelIngressOutboundPort {
  // E-W02: the return union adds the KIND-APPROPRIATE reply evidence
  // (the NotificationDelivery branch is PRESERVED — existing ports
  // satisfy the widened type unchanged).
  deliver(input: {
    eventId: string;
    principalId: string;
    conversation: ChannelConversationDimensions;
  }): Promise<NotificationDelivery | ChannelReplyEvidence>;
}

// ============================================================================
// Options + result
// ============================================================================

export interface ChannelIngressAddressing {
  /** the canonical, runtime-derived namespaced binding key (S-A deriveBindingKey). */
  key: NamespacedBindingKey;
  /** the conversation dimensions (sender + destination stay DISTINCT — E-CF01). */
  conversation: ChannelConversationDimensions;
}

export interface ChannelIngressSeamOptions {
  /** development_only_opt_in REQUIRED: anything other than true => EVERY mutation
   *  refuses (legacy_default PRESERVE). */
  enabled: boolean;
  /** the adapter's declared identity (frozen source kind — E-CF01). */
  adapter: ChannelAdapterIdentity;
  lifecycle: ChannelIngressLifecyclePort;
  bindings: ChannelIngressBindingPort;
  outbound: ChannelIngressOutboundPort;
  audit?: (decision: { op: string; detail: string }) => void;
}

export interface ChannelIngressResult {
  schemaVersion: "channel-ingress-result-v1";
  accepted: boolean;
  refusalReason?: string;
  eventId?: string;
  /** true when the inbound was a retransmission (dedup HIT) — NO second mission. */
  duplicate?: boolean;
  state?: InboundLifecycleState;
}

// ============================================================================
// The seam
// ============================================================================

export class ChannelIngressSeam {
  #opts: ChannelIngressSeamOptions;
  #stopped = false;

  constructor(opts: ChannelIngressSeamOptions) {
    if (!opts || typeof opts !== "object") {
      throw new ChannelIngressSeamRefusalError("ChannelIngressSeam: options must be an object");
    }
    if (!opts.adapter || opts.adapter.schemaVersion !== "channel-adapter-identity-v1") {
      throw new ChannelIngressSeamRefusalError("ChannelIngressSeam: a valid adapter identity is required");
    }
    if (!opts.lifecycle || !opts.bindings || !opts.outbound) {
      throw new ChannelIngressSeamRefusalError("ChannelIngressSeam: lifecycle, bindings and outbound ports are required");
    }
    this.#opts = opts;
  }

  get enabled(): boolean { return this.#opts.enabled === true && !this.#stopped; }

  /** Process ONE normalized inbound through the full governed seam. Fail-closed at
   *  every boundary; a refusal NEVER leaves a partial cognitive turn. */
  async processInbound(
    input: PresenceEventNormalizeInput,
    addressing: ChannelIngressAddressing,
  ): Promise<ChannelIngressResult> {
    const audit = (detail: string) => this.#opts.audit?.({ op: "ingress", detail });
    // (0) development_only_opt_in REQUIRED.
    if (this.#stopped) {
      return this.#refuse("ingress: stop() is TERMINAL and conserves ownership (E-CE12)");
    }
    if (this.#opts.enabled !== true) {
      return this.#refuse("ingress: refused — development_only_opt_in REQUIRED (legacy_default PRESERVE)");
    }
    if (!input || !addressing || !addressing.key || !addressing.conversation) {
      return this.#refuse("ingress: normalized input + addressing (key + conversation) are required");
    }

    // (1) authenticated principal + CURRENT binding — re-checked HERE, fail-closed.
    const binding = this.#opts.bindings.resolveBinding(addressing.key);
    const principalId = principalFromVerifiedBinding(binding, binding ? this.#opts.bindings.bindingIsDurable(binding) : false);
    if (!principalId) {
      audit(`refused: no VERIFIED + durable binding for key ${addressing.key.canonical} (E-N01/E-CE01)`);
      return this.#refuse("ingress: no verified+durable binding — REFUSED (E-N01/E-CE01)");
    }

    // (2) scoped surfaces per binding/kind — UNKNOWN kind REFUSED (never private).
    let surfaces: readonly string[];
    try {
      surfaces = resolveScopedSurfaces(binding as ChannelIdentityBinding);
    } catch (err) {
      audit(`refused: isolation for key ${addressing.key.canonical}: ${String(err)}`);
      return this.#refuse(`ingress: isolation refusal — REFUSED (E-N02/E-CE06): ${String(err)}`);
    }
    if (!surfaces || surfaces.length === 0) {
      return this.#refuse("ingress: empty scoped surfaces — REFUSED (E-N02)");
    }

    // E-CF01: build the FIVE distinct identities (validates the adapter source kind maps
    // onto the frozen trust vocabulary; sender/conversation stay distinct; principal is
    // from the VERIFIED binding ONLY — never channel metadata).
    try {
      channelTrustDimensions({ adapter: this.#opts.adapter, conversation: addressing.conversation, principalId });
    } catch (err) {
      return this.#refuse(`ingress: trust-dimensions refusal — REFUSED (E-CF01): ${String(err)}`);
    }

    // (E-N04/E-CF03) durable ingest: event-log persistence + dedup + the ack gate.
    const ingested = this.#opts.lifecycle.ingest(input);
    const eventId = ingested.eventId;
    if (ingested.duplicate) {
      // E-CE07: a retransmission is a dedup HIT — NO second mission, NO second turn.
      audit(`event ${eventId}: retransmission (dedup HIT) — NO second mission (E-CE07)`);
      return { schemaVersion: "channel-ingress-result-v1", accepted: true, eventId, duplicate: true, state: ingested.state };
    }

    // Exclusive durable processing claim correlated to the event identity (E-CF03).
    const reserved = this.#opts.lifecycle.reserveProcessing(eventId, principalId);
    if (!reserved || !reserved.claim) {
      return this.#refuse(`ingress: no durable processing claim for event ${eventId} — REFUSED (E-CF03)`, eventId);
    }

    // (3/4/5) the governed cognitive turn — rides the EXISTING unified governed ingress
    // (the lifecycle's injected governedTurn hook => the governed path enforces D-001
    // scheduling + aggregate accounting, current authority + effect durability, and
    // quiescence + non-downgrade). NO second cognitive runtime. A failed turn is NEVER
    // blind-replayed (E-CE09): the claim stays turn_started; recovery reports uncertainty.
    try {
      await this.#opts.lifecycle.runGovernedTurn(eventId);
    } catch (err) {
      audit(`event ${eventId}: governed turn failed (${String(err)}) — explicit uncertainty, NO blind replay (E-CE09)`);
      return {
        schemaVersion: "channel-ingress-result-v1",
        accepted: false,
        refusalReason: `governed turn failed — explicit uncertainty, NO blind replay (E-CE09): ${String(err)}`,
        eventId,
        state: "processing_reserved",
      };
    }

    // The correlated, persisted response milestone (E-CF04).
    this.#opts.lifecycle.markResponsePersisted(eventId);

    // Outbound delivery: the reply correlates to the inbound event + the RUNTIME-verified
    // destination (E-CF04/E-CE10). The adapter-specific port performs the authoritative
    // per-kind correlation (NO synthetic mission/subscription for a conversational reply).
    let delivery: NotificationDelivery;
    try {
      delivery = await this.#opts.outbound.deliver({ eventId, principalId, conversation: addressing.conversation });
    } catch (err) {
      audit(`event ${eventId}: outbound delivery failed (${String(err)}) — NO blind resend without evidence (E-CE09)`);
      return {
        schemaVersion: "channel-ingress-result-v1",
        accepted: false,
        refusalReason: `outbound delivery failed — NO blind resend (E-CE09): ${String(err)}`,
        eventId,
        state: "response_persisted",
      };
    }
    this.#opts.lifecycle.observeDelivery(eventId, delivery);
    audit(`event ${eventId}: governed ingress complete — principal ${principalId}, surfaces [${surfaces.join(", ")}]`);
    return { schemaVersion: "channel-ingress-result-v1", accepted: true, eventId, duplicate: false, state: "delivery_observed" };
  }

  /** Terminal (E-CE12): conserves ownership; a NEW instance owns the seam after stop. */
  stop(): void { this.#stopped = true; }

  #refuse(reason: string, eventId?: string): ChannelIngressResult {
    this.#opts.audit?.({ op: "ingress", detail: `REFUSAL: ${reason}` });
    return { schemaVersion: "channel-ingress-result-v1", accepted: false, refusalReason: reason, eventId };
  }
}

export function createChannelIngressSeam(opts: ChannelIngressSeamOptions): ChannelIngressSeam {
  return new ChannelIngressSeam(opts);
}