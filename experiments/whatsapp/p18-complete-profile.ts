/**
 * G001-P18-R14 (REV-G-001-71, P18-BC13, P0 BLOCKING FOR ADOPTION) — THE
 * COMPLETE GOVERNED PROFILE (the DEDICATED HOST COMPOSITION).
 *
 * THE GAP THIS CLOSES: W31 demonstrates that the fixture CAN compose all
 * the primitives, but the code/config still carried SEPARATE options +
 * callbacks (trusted connection, current generation, verified account,
 * outbound ledger, OI-originated delivery registry, governed turn
 * composition) — a host could accidentally omit one while declaring
 * itself governed. The ADOPTABLE path must AUTOMATICALLY guarantee the
 * composition.
 *
 * WHAT THIS IS: a DEDICATED HOST COMPOSITION that REUSES the EXISTING
 * components (the R10 generic governed path + the P18 ingress seam +
 * the P18 controlled transport options) — NO second runtime, NO second
 * IAM, NO new subsystem (the composition directive: «il valore del
 * progetto dipende dalla composizione delle primitive già costruite»).
 *
 * MANDATORY IN THE ADOPTABLE PROFILE (each => an EXPLICIT Refusal if
 * absent — fail closed; the composition NEVER degrades to a partial
 * guarantee):
 *   1. verified account binding        (verifiedAccount probe)
 *   2. trusted connection              (trustedConnection probe)
 *   3. verifiable generation           (connectionGeneration probe)
 *   4. durable dedup                   (E001 inbound lifecycle port)
 *   5. outbound ledger                 (E001 outbound ledger port)
 *   6. echo prevention                  (OI-originated delivery registry)
 *   7. P17 policy                       (policyDataDir — the LIVE reader)
 *   8. recipient binding               (account + the recipient-bound
 *                                       delivery gate)
 *   9. pre-delivery review             (the R09/R13/R14 review — ALWAYS
 *                                      composed in the profile)
 *  10. P15 governed session            (the SessionsStore over dataDir —
 *                                      the R10 deterministic session)
 *
 * THE ABSENCE DISCIPLINE: the ABSENCE of the entire WhatsApp integration
 * CONTINUES to preserve the baseline (ABSENT => production
 * byte-identical — the Gateway gate stands; this module is NEVER
 * imported by the production path).
 *
 * SEAM DISCIPLINE: EXPERIMENTAL (OFFLINE, additive). Node
 * --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties.
 */

import type { ChannelBinding, ChannelPolicy, PrincipalAssociation } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createP18GovernedPath } from "./p18-governed-path.ts";
import { createP18IngressSeam } from "../../packages/gateway/src/p18-ingress-seam.ts";
import type { P18IngressSeam, P18DeliveryRecord, OIOriginatedDelivery } from "../../packages/gateway/src/p18-ingress-seam.ts";
import type { P18DurableDedupPort, P18OutboundLedgerPort } from "./p18-transport.ts";

/** The explicit refusal codes (each MANDATORY dependency names its OWN
 *  code — an absence is NEVER silent; the composition NEVER degrades to
 *  a partial guarantee). */
export const P18_PROFILE_REFUSAL_CODES = {
  MISSING_ACCOUNT: "P18-PROFILE-MISSING-ACCOUNT",
  MISSING_OWNER_BINDING: "P18-PROFILE-MISSING-OWNER-BINDING",
  MISSING_POLICY_DIR: "P18-PROFILE-MISSING-POLICY-DIR",
  MISSING_DATA_DIR: "P18-PROFILE-MISSING-DATA-DIR",
  MISSING_CALL_DEVICE: "P18-PROFILE-MISSING-CALL-DEVICE",
  MISSING_VERIFIED_ACCOUNT: "P18-PROFILE-MISSING-VERIFIED-ACCOUNT",
  MISSING_TRUSTED_CONNECTION: "P18-PROFILE-MISSING-TRUSTED-CONNECTION",
  MISSING_GENERATION_PROBE: "P18-PROFILE-MISSING-GENERATION-PROBE",
  MISSING_DURABLE_DEDUP: "P18-PROFILE-MISSING-DURABLE-DEDUP",
  MISSING_OUTBOUND_LEDGER: "P18-PROFILE-MISSING-OUTBOUND-LEDGER",
  MISSING_OUTBOUND_DESTINATION: "P18-PROFILE-MISSING-OUTBOUND-DESTINATION",
  MISSING_OI_DELIVERIES: "P18-PROFILE-MISSING-OI-DELIVERIES",
  MISSING_DELIVER: "P18-PROFILE-MISSING-DELIVER",
} as const;

export interface P18CompleteProfileDeps {
  /** The linked account JID (the recipient-binding identity). MANDATORY. */
  account: string;
  /** The host-verified owner SENDER JID + the owner policy. MANDATORY. */
  ownerSender: string;
  ownerPolicy: ChannelPolicy;
  /** The authoritative P17 policy dataDir (the LIVE reader). MANDATORY. */
  policyDataDir: string;
  /** The stores root (the P15 governed session — SessionsStore over the
   *  SAME dataDir). MANDATORY. */
  dataDir: string;
  /** The host-supplied device effect boundary. MANDATORY. */
  callDevice: (deviceId: string, method: string, params?: unknown) => Promise<unknown>;
  /** The AUTHORITATIVE account origin probe. MANDATORY. */
  verifiedAccount: () => string | null;
  /** The trusted-connection probe. MANDATORY. */
  trustedConnection: () => boolean;
  /** The CURRENT connection generation probe. MANDATORY. */
  connectionGeneration: () => number;
  /** The E001 durable inbound lifecycle port. MANDATORY. */
  durableDedup: P18DurableDedupPort;
  /** The E001 outbound ledger port. MANDATORY. */
  outboundLedger: P18OutboundLedgerPort;
  /** The runtime-verified delivery destination. MANDATORY. */
  outboundDestination: string;
  /** The OI-originated delivery registry (echo prevention). MANDATORY. */
  oiDeliveries: () => readonly OIOriginatedDelivery[];
  /** The host-supplied deliver port (the send boundary). MANDATORY. */
  deliver: (rec: P18DeliveryRecord) => { ok: boolean; code?: string; reason?: string };
  /** Optional: the host-maintained authorized interlocutor whitelist
   *  (the transport projection surface). */
  authorizedInterlocutors?: readonly string[];
  /** Optional: the observational hostname. */
  hostname?: string;
  /** Optional: explicit principal associations. */
  associations?: readonly PrincipalAssociation[];
}

export interface P18CompleteGovernedProfile {
  /** The composed ingress seam (the ONE enforcement boundary — every
   *  gate composed ONCE). */
  seam: P18IngressSeam;
  /** The Gateway ingress config fragment (the adoptable wiring — the
   *  Gateway composes the seam EXACTLY ONCE from it; every gate is
   *  PRESENT by construction). */
  toGatewayIngressConfig(): Record<string, unknown>;
  /** The controlled transport options (requireRecipientBinding +
   *  generationEnforcement + the durable dedup + the outbound ledger —
   *  the SAME ports the seam rides). */
  transportOptions(stateDir: string): Record<string, unknown>;
  /** The deterministic session id of a binding (the R10 derivation). */
  sessionIdFor(binding: ChannelBinding): string;
}

export function createP18CompleteGovernedProfile(deps: P18CompleteProfileDeps): P18CompleteGovernedProfile {
  if (!deps || typeof deps !== "object") throw new Error(P18_PROFILE_REFUSAL_CODES.MISSING_ACCOUNT + ": the profile requires a dependencies object (fail closed)");
  const refuse = (code: string, what: string): never => {
    throw new Error(code + ": the MANDATORY dependency is ABSENT — " + what + " (the adoptable governed profile NEVER degrades to a partial guarantee; fail closed)");
  };
  // ---- the MANDATORY dependencies (each => its OWN explicit Refusal). ----
  if (typeof deps.account !== "string" || !deps.account) refuse(P18_PROFILE_REFUSAL_CODES.MISSING_ACCOUNT, "the linked account (the recipient-binding identity)");
  if (typeof deps.ownerSender !== "string" || !deps.ownerSender) refuse(P18_PROFILE_REFUSAL_CODES.MISSING_OWNER_BINDING, "the host-verified owner sender binding");
  if (!deps.ownerPolicy || typeof deps.ownerPolicy !== "object") refuse(P18_PROFILE_REFUSAL_CODES.MISSING_OWNER_BINDING, "the owner authority policy");
  if (typeof deps.policyDataDir !== "string" || !deps.policyDataDir) refuse(P18_PROFILE_REFUSAL_CODES.MISSING_POLICY_DIR, "the authoritative P17 policy directory");
  if (typeof deps.dataDir !== "string" || !deps.dataDir) refuse(P18_PROFILE_REFUSAL_CODES.MISSING_DATA_DIR, "the stores root (the P15 governed session)");
  if (typeof deps.callDevice !== "function") refuse(P18_PROFILE_REFUSAL_CODES.MISSING_CALL_DEVICE, "the device effect boundary");
  if (typeof deps.verifiedAccount !== "function") refuse(P18_PROFILE_REFUSAL_CODES.MISSING_VERIFIED_ACCOUNT, "the verified account binding probe");
  if (typeof deps.trustedConnection !== "function") refuse(P18_PROFILE_REFUSAL_CODES.MISSING_TRUSTED_CONNECTION, "the trusted connection probe");
  if (typeof deps.connectionGeneration !== "function") refuse(P18_PROFILE_REFUSAL_CODES.MISSING_GENERATION_PROBE, "the verifiable generation probe");
  if (!deps.durableDedup || typeof deps.durableDedup !== "object" || typeof deps.durableDedup.ingest !== "function") refuse(P18_PROFILE_REFUSAL_CODES.MISSING_DURABLE_DEDUP, "the E001 durable dedup port");
  if (!deps.outboundLedger || typeof deps.outboundLedger !== "object" || typeof deps.outboundLedger.reserve !== "function" || typeof deps.outboundLedger.state !== "function") refuse(P18_PROFILE_REFUSAL_CODES.MISSING_OUTBOUND_LEDGER, "the E001 outbound ledger port");
  if (typeof deps.outboundDestination !== "string" || !deps.outboundDestination) refuse(P18_PROFILE_REFUSAL_CODES.MISSING_OUTBOUND_DESTINATION, "the runtime-verified delivery destination");
  if (typeof deps.oiDeliveries !== "function") refuse(P18_PROFILE_REFUSAL_CODES.MISSING_OI_DELIVERIES, "the OI-originated delivery registry (echo prevention)");
  if (typeof deps.deliver !== "function") refuse(P18_PROFILE_REFUSAL_CODES.MISSING_DELIVER, "the deliver port (the send boundary)");

  // ---- THE COMPOSITION (REUSED components — NO second runtime). ----
  const path = createP18GovernedPath({
    dataDir: deps.dataDir,
    policyDataDir: deps.policyDataDir,
    callDevice: deps.callDevice,
    ...(typeof deps.hostname === "string" && deps.hostname ? { hostname: deps.hostname } : {}),
  });

  const runGovernedTurn = async (input: { principalId: string; message: string; binding?: ChannelBinding }): Promise<{ text: string }> => {
    // Fail closed: the VERIFIED binding is REQUIRED (the composition
    // NEVER runs a turn without it).
    if (!input || !input.binding) throw new Error("P18-PROFILE-BINDING-REQUIRED: the governed turn requires the VERIFIED binding (fail closed)");
    const res = await path.runForBinding(input.binding, String(input.message ?? ""));
    return { text: res.text };
  };

  const ledgerStateFor = (sendId: string): { state: string } | null => {
    const st = deps.outboundLedger.state(sendId);
    return st ? { state: String(st.state) } : null;
  };

  const seam = createP18IngressSeam({
    account: deps.account,
    ownerSender: deps.ownerSender,
    ownerPolicy: deps.ownerPolicy,
    policyDataDir: deps.policyDataDir,
    ...(deps.associations !== undefined ? { associations: deps.associations } : {}),
    runGovernedTurn,
    deliver: deps.deliver,
    // ---- EVERY gate PRESENT by construction (the adoption guarantee). ----
    recipientBoundDelivery: true,
    preDeliveryReview: true,
    mandatoryGeneration: true,
    explicitReplyAuthorization: true,
    adoptableProfile: true,
    connectionGeneration: deps.connectionGeneration,
    verifiedAccount: deps.verifiedAccount,
    trustedConnection: deps.trustedConnection,
    oiDeliveries: deps.oiDeliveries,
    ledgerStateFor,
  });

  return {
    seam,
    sessionIdFor: (binding: ChannelBinding) => path.sessionIdFor(binding),
    toGatewayIngressConfig(): Record<string, unknown> {
      return {
        enabled: true,
        account: deps.account,
        ownerSender: deps.ownerSender,
        ownerPolicy: deps.ownerPolicy,
        policyDataDir: deps.policyDataDir,
        ...(deps.associations !== undefined ? { associations: deps.associations } : {}),
        runGovernedTurn,
        deliver: deps.deliver as (rec: { sendId: string; missionId: string; body: string }) => { ok: boolean; code?: string; reason?: string },
        recipientBoundDelivery: true,
        preDeliveryReview: true,
        mandatoryGeneration: true,
        explicitReplyAuthorization: true,
        adoptableProfile: true,
        connectionGeneration: deps.connectionGeneration,
        verifiedAccount: deps.verifiedAccount,
        trustedConnection: deps.trustedConnection,
        oiDeliveries: deps.oiDeliveries,
        ledgerStateFor,
      };
    },
    transportOptions(stateDir: string): Record<string, unknown> {
      return {
        account: deps.account,
        stateDir,
        requireRecipientBinding: true,
        generationEnforcement: true,
        ...(deps.authorizedInterlocutors !== undefined ? { authorizedInterlocutors: deps.authorizedInterlocutors } : {}),
        durableDedup: deps.durableDedup,
        outboundLedger: deps.outboundLedger,
        outboundDestination: deps.outboundDestination,
      };
    },
  };
}
