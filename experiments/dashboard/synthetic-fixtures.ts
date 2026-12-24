/**
 * P16-D (REV-G-001-55/56) — SYNTHETIC-DATA FIXTURE for the owner
 * permission dashboard's graphical/functional proof.
 *
 * OFFLINE + EXPERIMENTAL ONLY. The fixture set is a DEDICATED synthetic
 * account / conversation / sender set, clearly labelled SYNTHETIC. It is
 * NEVER presented as real platform validation:
 *
 *   real_platform_validation: NOT_PERFORMED
 *
 * NO real WhatsApp connection is made; NO WhatsApp client library is
 * imported or installed; the dashboard is never auto-enabled and production
 * stays DISABLED pending review (contract §0.6 + §3). The fixture confers NO
 * privileges on the frozen E001 official-API vertical.
 *
 * The synthetic bindings / policies / grant rows / state context are the
 * SINGLE SOURCE OF TRUTH in the projection module
 * (packages/gateway/src/dashboard-permission-projection.ts); this file
 * RE-EXPORTS them (no duplicated data) and adds the dedicated labelling +
 * the suite-facing helpers.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces.
 */

import {
  SYNTHETIC_FIXTURE_BINDINGS,
  SYNTHETIC_PROOF_POLICY,
  SYNTHETIC_PROOF_GRANTS,
  SYNTHETIC_STATE_GRANTS,
  SYNTHETIC_STATE_CTX,
  SYNTHETIC_ADMIN_IDENTITIES,
  SYNTHETIC_ADMIN_POLICY,
  SYNTHETIC_PROOF_LABEL,
  projectSyntheticProof,
  PERMISSION_STATES,
  PERMISSION_STATE_LABELS,
  type ChannelBinding,
  type ChannelPolicy,
} from "../../packages/gateway/src/dashboard-permission-projection.ts";

/** The fixture is SYNTHETIC — never real platform validation. */
export const REAL_PLATFORM_VALIDATION = "NOT_PERFORMED" as const;

/** The dedicated synthetic account / conversation / sender set (host-verified
 *  ChannelBinding shapes ONLY — NEVER message content). */
export const SYNTHETIC_ACCOUNTS = SYNTHETIC_FIXTURE_BINDINGS.map((b) => b.account);
export const SYNTHETIC_CONVERSATIONS = SYNTHETIC_FIXTURE_BINDINGS.map((b) => b.conversation);
export const SYNTHETIC_SENDERS = SYNTHETIC_FIXTURE_BINDINGS.map((b) => b.sender ?? "");

export {
  SYNTHETIC_FIXTURE_BINDINGS,
  SYNTHETIC_PROOF_POLICY,
  SYNTHETIC_PROOF_GRANTS,
  SYNTHETIC_STATE_GRANTS,
  SYNTHETIC_STATE_CTX,
  SYNTHETIC_ADMIN_IDENTITIES,
  SYNTHETIC_ADMIN_POLICY,
  SYNTHETIC_PROOF_LABEL,
  PERMISSION_STATES,
  PERMISSION_STATE_LABELS,
};

/** The synthetic proof block (the FIVE states demonstrated; NO privileges). */
export function syntheticProofBlock() {
  const sp = projectSyntheticProof();
  return { ...sp, real_platform_validation: REAL_PLATFORM_VALIDATION };
}

/** Assert the fixture set is clearly labelled SYNTHETIC + NOT real platform
 *  validation (the labelling discipline; used by the witness suites). */
export function assertSyntheticLabelling(): void {
  if (!SYNTHETIC_PROOF_LABEL.includes("SYNTHETIC")) {
    throw new Error("the synthetic fixture label must include SYNTHETIC");
  }
  if (REAL_PLATFORM_VALIDATION !== "NOT_PERFORMED") {
    throw new Error("real_platform_validation must be NOT_PERFORMED");
  }
  for (const b of SYNTHETIC_FIXTURE_BINDINGS) {
    if (!b.account.includes("synthetic")) {
      throw new Error("every synthetic account must be clearly labelled SYNTHETIC");
    }
  }
}
