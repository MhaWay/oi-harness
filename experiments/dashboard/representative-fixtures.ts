/**
 * P16-D2 — REPRESENTATIVE SYNTHETIC DATASET for the person-centric owner
 * permission dashboard.
 *
 * OFFLINE + EXPERIMENTAL + CLEARLY LABELLED SYNTHETIC. The dataset is a
 * DEDICATED synthetic account / conversation / sender / device set; it is
 * NEVER presented as real platform validation:
 *
 *   real_platform_validation: NOT_PERFORMED
 *
 * The dataset is a PRESENTATION fixture ONLY: it confers NO privileges, it
 * is NOT a second IAM store, and every row it feeds rides the EXISTING
 * frozen projection (projectDashboardMatrix) + the frozen authority
 * vocabulary. The host config surface consumes it through the SAME gated
 * `p16Dashboard` config (bindings / policyFor / display) — the evidence
 * gateway wires it by seeding the EXISTING host surfaces (grants store /
 * device registry / device profiles), never a parallel store.
 *
 * Shape (per the P16-D2 redesign task):
 *   - 1 owner;
 *   - 2 collaborators with DIFFERENT permissions (read-only memory vs no
 *     memory at all);
 *   - 3 authorized contacts;
 *   - 1 unknown interlocutor (NO policy => EVERY row an EXPLICIT fail-closed
 *     refusal; NO alias => the abbreviated host-verified identifier);
 *   - 1 revoked interlocutor (the host withdrew the applicable action
 *     policy => an empty whitelist => EVERY row the EXPLICIT refusal
 *     `no_applicable_policy`; the pure proof below additionally
 *     demonstrates the literal `revoked` presentation state);
 *   - 3 devices with DIFFERENT states: online+trusted, offline,
 *     untrusted;
 *   - at least one approval request represented through host state: the
 *     standing tool grant on the UNTRUSTED device projects the
 *     `subordinate_to_approval` state (the per-invocation approval step).
 *
 * Node --experimental-strip-types: NO enums, NO namespaces.
 */

import {
  projectDashboardMatrix,
  type ChannelBinding,
  type ChannelPolicy,
  type DashboardMatrix,
  type DashboardRow,
} from "../../packages/gateway/src/dashboard-permission-projection.ts";

/** The fixture is SYNTHETIC — never real platform validation. */
export const REPRESENTATIVE_LABEL =
  "SYNTHETIC — representative offline dataset for the P16-D2 dashboard proof; NOT real platform validation (real_platform_validation: NOT_PERFORMED)";
export const REAL_PLATFORM_VALIDATION = "NOT_PERFORMED" as const;

// ----------------------------------------------------------------------------
// The three devices with DIFFERENT states (host registry / profiles state).
// ----------------------------------------------------------------------------
export const DEV_ONLINE_TRUSTED = "synthetic-rep-dev-online@host"; // connected + trusted
export const DEV_OFFLINE = "synthetic-rep-dev-offline@host"; // not connected
export const DEV_UNTRUSTED = "synthetic-rep-dev-untrusted@host"; // connected, NOT trusted

// ----------------------------------------------------------------------------
// The people (host-verified ChannelBinding dimensions ONLY — NEVER message
// content). Every account carries the "synthetic" marker (labelling).
// ----------------------------------------------------------------------------
const dm = (local: string): string => local + "@s.whatsapp.net";

export interface RepresentativePerson {
  readonly id: string;
  readonly role: "owner" | "collaborator" | "authorized-contact" | "unknown" | "revoked";
  readonly binding: ChannelBinding;
  /** Host-maintained display alias (ABSENT => the abbreviated identifier). */
  readonly alias?: string;
  /** Host-assigned profile label (NEVER derived from permission similarity).
   *  BC01 (REV-G-001-61): the label NEVER asserts a revocation the runtime
   *  cannot demonstrate — a documented previous role is presented as
   *  "Profilo precedente: <role>". */
  readonly profile?: string;
  /** BC01 (REV-G-001-61): the DOCUMENTED previous role of the identity
   *  (host documentation ONLY — NEVER an authority fact, NEVER a derived
   *  inference). ABSENT => the presentation shows "Nessun profilo attivo"
   *  (insufficient evidence NEVER produces a profile claim). */
  readonly previousRole?: string;
}

export const REPRESENTATIVE_PEOPLE: readonly RepresentativePerson[] = [
  {
    id: "owner",
    role: "owner",
    binding: {
      channel: "whatsapp",
      account: dm("synthetic-rep-owner-account"),
      sender: dm("synthetic-rep-owner-sender"),
      conversation: dm("synthetic-rep-owner-dm"),
      isGroup: false,
      device: DEV_ONLINE_TRUSTED,
    },
    alias: "Sofia",
    profile: "Proprietario",
  },
  {
    id: "collab-readonly",
    role: "collaborator",
    binding: {
      channel: "whatsapp",
      account: dm("synthetic-rep-collab-a-account"),
      sender: dm("synthetic-rep-collab-a-sender"),
      conversation: dm("synthetic-rep-collab-a-dm"),
      isGroup: false,
      device: DEV_ONLINE_TRUSTED,
    },
    alias: "Luca",
    profile: "Collaboratore (sola lettura)",
  },
  {
    id: "collab-no-memory",
    role: "collaborator",
    binding: {
      channel: "whatsapp",
      account: dm("synthetic-rep-collab-b-account"),
      sender: dm("synthetic-rep-collab-b-sender"),
      conversation: dm("synthetic-rep-collab-b-dm"),
      isGroup: false,
      device: DEV_OFFLINE,
    },
    alias: "Giulia",
    profile: "Collaboratore",
  },
  {
    id: "contact-1",
    role: "authorized-contact",
    binding: {
      channel: "whatsapp",
      account: dm("synthetic-rep-contact-1-account"),
      sender: dm("synthetic-rep-contact-1-sender"),
      conversation: dm("synthetic-rep-contact-1-dm"),
      isGroup: false,
    },
    alias: "Marco",
    profile: "Contatto autorizzato",
  },
  {
    id: "contact-2",
    role: "authorized-contact",
    binding: {
      channel: "whatsapp",
      account: dm("synthetic-rep-contact-2-account"),
      sender: dm("synthetic-rep-contact-2-sender"),
      conversation: dm("synthetic-rep-contact-2-dm"),
      isGroup: false,
    },
    alias: "Elena",
    profile: "Contatto autorizzato",
  },
  {
    id: "contact-3",
    role: "authorized-contact",
    binding: {
      channel: "whatsapp",
      account: dm("synthetic-rep-contact-3-account"),
      sender: dm("synthetic-rep-contact-3-sender"),
      conversation: dm("synthetic-rep-contact-3-dm"),
      isGroup: false,
    },
    alias: "Paolo",
    profile: "Contatto autorizzato",
  },
  {
    // The UNKNOWN interlocutor: NO policy applies => EVERY row an EXPLICIT
    // fail-closed refusal; NO host alias => the abbreviated host-verified
    // identifier; an account-level binding (NO sender).
    id: "unknown",
    role: "unknown",
    binding: {
      channel: "whatsapp",
      account: dm("synthetic-rep-unknown-account"),
      conversation: dm("synthetic-rep-unknown-dm"),
      isGroup: false,
    },
  },
  {
    // The REVOKED interlocutor: the host WITHDREW the applicable action
    // policy (an empty whitelist => EVERY row the EXPLICIT refusal
    // `no_applicable_policy` — explicit denial, NEVER a silent allow). The
    // PURE proof below additionally demonstrates the literal `revoked`
    // state. BC01 (REV-G-001-61): the host profile label NEVER asserts a
    // revocation the runtime cannot demonstrate — the host documents the
    // PREVIOUS role ("Collaboratore") and the presentation renders it as
    // "Profilo precedente: Collaboratore" (a documented past role, NOT a
    // revocation claim).
    id: "revoked",
    role: "revoked",
    binding: {
      channel: "whatsapp",
      account: dm("synthetic-rep-revoked-account"),
      sender: dm("synthetic-rep-revoked-sender"),
      conversation: dm("synthetic-rep-revoked-dm"),
      isGroup: false,
      device: DEV_ONLINE_TRUSTED,
    },
    alias: "Anna",
    previousRole: "Collaboratore",
    profile: "Profilo precedente: Collaboratore",
  },
];

/** The host-verified bindings to project (the config surface consumes these). */
export const REPRESENTATIVE_BINDINGS: readonly ChannelBinding[] = REPRESENTATIVE_PEOPLE.map((p) => p.binding);

// ----------------------------------------------------------------------------
// The per-binding policies (the host-side resolver; EXACT rows, no
// wildcards). The two collaborators DIFFER: read-only scoped memory vs no
// memory access at all.
// ----------------------------------------------------------------------------
const POLICY_OWNER: ChannelPolicy = {
  actionWhitelist: ["chat", "reply", "memory.read", "memory.write", "device.status", "tool:fs.read", "tool:fs.write"],
  privilegedActions: [],
  authorizedRecipients: [dm("synthetic-rep-owner-dm")],
  authorizedGroups: [],
  authorizedDevices: [DEV_ONLINE_TRUSTED],
  readableMemory: ["oi.rep"],
  writableMemory: ["oi.rep"],
};
const POLICY_COLLAB_READONLY: ChannelPolicy = {
  actionWhitelist: ["chat", "reply", "memory.read", "device.status"],
  privilegedActions: [],
  authorizedRecipients: [dm("synthetic-rep-collab-a-dm")],
  authorizedGroups: [],
  authorizedDevices: [DEV_ONLINE_TRUSTED],
  readableMemory: ["oi.rep"],
  writableMemory: [], // a read grant NEVER implies write
};
const POLICY_COLLAB_NO_MEMORY: ChannelPolicy = {
  actionWhitelist: ["chat", "reply"],
  privilegedActions: [],
  authorizedRecipients: [dm("synthetic-rep-collab-b-dm")],
  authorizedGroups: [],
  authorizedDevices: [DEV_OFFLINE],
};
const POLICY_CONTACT = (conversationLocal: string): ChannelPolicy => ({
  actionWhitelist: ["chat", "reply"],
  privilegedActions: [],
  authorizedRecipients: [dm(conversationLocal)],
  authorizedGroups: [],
});
/** The REVOKED interlocutor: the applicable action policy was WITHDRAWN —
 *  an EMPTY whitelist => EVERY row the EXPLICIT refusal
 *  `no_applicable_policy` (fail closed; absence never degrades to allow). */
const POLICY_REVOKED: ChannelPolicy = { actionWhitelist: [] };

/** The host-side policy resolver (the SAME shape the gated config consumes).
 *  ABSENT for the unknown interlocutor => EVERY row an EXPLICIT
 *  `policy_unavailable` refusal (fail closed). */
export function representativePolicyFor(binding: ChannelBinding): ChannelPolicy | undefined {
  switch (binding.conversation) {
    case dm("synthetic-rep-owner-dm"): return POLICY_OWNER;
    case dm("synthetic-rep-collab-a-dm"): return POLICY_COLLAB_READONLY;
    case dm("synthetic-rep-collab-b-dm"): return POLICY_COLLAB_NO_MEMORY;
    case dm("synthetic-rep-contact-1-dm"): return POLICY_CONTACT("synthetic-rep-contact-1-dm");
    case dm("synthetic-rep-contact-2-dm"): return POLICY_CONTACT("synthetic-rep-contact-2-dm");
    case dm("synthetic-rep-contact-3-dm"): return POLICY_CONTACT("synthetic-rep-contact-3-dm");
    case dm("synthetic-rep-revoked-dm"): return POLICY_REVOKED;
    default: return undefined; // the unknown interlocutor: NO applicable policy
  }
}

/** The host-maintained DISPLAY maps (PRESENTATION ONLY — keys are the
 *  host-verified account dimensions; an ABSENT entry renders the abbreviated
 *  host-verified identifier; a profile is NEVER inferred from permission
 *  similarity). */
export const REPRESENTATIVE_DISPLAY_NAMES: Record<string, string> = Object.fromEntries(
  REPRESENTATIVE_PEOPLE.filter((p) => p.alias !== undefined).map((p) => [p.binding.account, p.alias as string]),
);
export const REPRESENTATIVE_DISPLAY_PROFILES: Record<string, string> = Object.fromEntries(
  REPRESENTATIVE_PEOPLE.filter((p) => p.profile !== undefined).map((p) => [p.binding.account, p.profile as string]),
);

// ----------------------------------------------------------------------------
// The host device / grants state the evidence gateway seeds through the
// EXISTING host surfaces (grants store / device registry / device profiles).
// ----------------------------------------------------------------------------
/** The standing tool grants (EXACT (deviceId, tool) rows — no wildcards). */
export const REPRESENTATIVE_GRANTS: readonly { readonly deviceId: string; readonly tool: string }[] = [
  { deviceId: DEV_ONLINE_TRUSTED, tool: "fs.read" },
  { deviceId: DEV_OFFLINE, tool: "fs.read" },
  { deviceId: DEV_UNTRUSTED, tool: "fs.read" },
];
/** The device presence the host registry projects (online/trusted states). */
export const REPRESENTATIVE_DEVICES: readonly { readonly id: string; readonly online: boolean; readonly trusted: boolean; readonly alias: string }[] = [
  { id: DEV_ONLINE_TRUSTED, online: true, trusted: true, alias: "Laptop studio" },
  { id: DEV_OFFLINE, online: false, trusted: true, alias: "Tablet salotto" },
  { id: DEV_UNTRUSTED, online: true, trusted: false, alias: "Tablet ospiti" },
];

// ----------------------------------------------------------------------------
// The PURE representative matrix (the same frozen projection, driven with
// the representative host state). It demonstrates ALL FIVE presentation
// states, INCLUDING the literal `revoked` state (a grant row that is NOT
// part of the live grants set — the AUTH-06 revocation shape).
// ----------------------------------------------------------------------------
/** The grant row that is ABSENT from the live set => the literal REVOCATI
 *  state (the AUTH-06 revocation shape: a revoked grant is NEVER
 *  available). */
const REVOKED_GRANT_ROW: { readonly deviceId: string; readonly tool: string } = { deviceId: DEV_ONLINE_TRUSTED, tool: "fs.write" };

export function projectRepresentativeMatrix(): DashboardMatrix {
  return projectDashboardMatrix({
    bindings: REPRESENTATIVE_BINDINGS,
    policyFor: representativePolicyFor,
    grants: [...REPRESENTATIVE_GRANTS, REVOKED_GRANT_ROW],
    revalidate: (deviceId, tool) =>
      REPRESENTATIVE_GRANTS.some((g) => g.deviceId === deviceId && g.tool === tool)
        ? { authorized: true }
        : { authorized: false, reason: "grant revoked or not found at dispatch time (AUTH-06)" },
    hostAuthorizedIdentities: ["admin"],
    administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
    operatorPrincipalId: "admin",
    memoryNamespaces: ["oi.rep"],
    deviceOperations: ["status"],
    // The device presence: DEV_OFFLINE offline; only DEV_ONLINE_TRUSTED
    // trusted (DEV_UNTRUSTED => the per-invocation approval step).
    stateContext: {
      liveGrants: REPRESENTATIVE_GRANTS.map((g) => ({ deviceId: g.deviceId, tool: g.tool })),
      offlineDevices: [DEV_OFFLINE],
      trustedDevices: [DEV_ONLINE_TRUSTED],
    },
  });
}

/** Collect every row of the matrix into a flat list (with category id). */
export function representativeRows(matrix: DashboardMatrix): { category: string; row: DashboardRow }[] {
  const out: { category: string; row: DashboardRow }[] = [];
  for (const cat of matrix.categories) for (const row of cat.rows) out.push({ category: cat.id, row });
  return out;
}

/** The person key lookup order the UI uses for the display maps (the
 *  host-verified binding dimensions ONLY). */
export function representativeLookupKeys(row: DashboardRow): string[] {
  return [row.conversation, row.sender, row.account, row.subject];
}

/** Generate n clearly-labelled SYNTHETIC stress bindings (the readability
 *  requirement: the Persone view stays readable with >=25 interlocutors
 *  WITHOUT auto-expanding all categories). */
export function buildStressBindings(n: number): ChannelBinding[] {
  const out: ChannelBinding[] = [];
  for (let i = 0; i < n; i++) {
    out.push({
      channel: "whatsapp",
      account: dm("synthetic-rep-stress-" + String(i)),
      sender: dm("synthetic-rep-stress-" + String(i) + "-sender"),
      conversation: dm("synthetic-rep-stress-" + String(i) + "-dm"),
      isGroup: false,
    });
  }
  return out;
}
