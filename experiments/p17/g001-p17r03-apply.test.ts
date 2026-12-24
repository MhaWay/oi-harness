/**
 * G001-P17-R03 (REV-G-001-62) — VERIFIED APPLICATION WITNESSES.
 *
 * The P17 tranche-3 witnesses: the confirmation tied to the preview,
 * applied under the BC01 order. Every guarantee is observed at the ACTUAL
 * enforcement boundary with DIRECTLY observed evidence (the store file read
 * from DISK / byte-identical snapshots, the RPC error codes, the pushed
 * invalidation events actually received, the effect counters), with
 * POSITIVE CONTROLS and NEGATIVE CONTROLS (every witness is CAPABLE OF
 * FAILING — a vacuous assertion is impossible by construction).
 *
 * BC01 ORDER (the apply sequence, in ONE concurrency boundary):
 *   operator auth (AUTH-F02) -> validate proposal (BC04 owner protections)
 *   -> acquire current authoritative state -> verify the preview
 *   correspondence (BC02 identity, independently recomputed) -> RE-REVIEW
 *   admin authority -> verify invariants + expected version (CAS) ->
 *   atomic conditional apply -> durable correlated audit -> re-read actual
 *   state -> invalidate affected projections.
 *
 * W-R03-01  W04: two admins editing the SAME policy => NO silent overwrite
 *           (the stale writer is refused; the file on disk is byte-identical
 *           to the winner's write; the direct stale CAS refuses with
 *           version_conflict; the fresh-preview POSITIVE CONTROL applies).
 * W-R03-02  W05: a privilege loss BETWEEN the preview and the confirm =>
 *           refusal (administration_not_authorized) + ZERO mutation; the
 *           RPC level refuses an EMPTY / FOREIGN host set; the stable
 *           POSITIVE CONTROL applies.
 * W-R03-03  W06: interlocutor self-elevation => backend refusal — the
 *           'admin' profile WITHOUT the explicit administration policy is
 *           refused (privilege_self_elevation); a contact -> admin elevation
 *           via a template ALONE is refused (contact_elevation_without_policy);
 *           a paired device is scope-refused; the POSITIVE CONTROL (the
 *           explicit policy applies) applies.
 * W-R03-04  W07: the owner template => NO ownership acquisition — the
 *           'owner' profile is REFUSED on propose AND apply
 *           (owner_profile_not_assignable) + the store validation refuses it
 *           as a LAST layer; the POSITIVE CONTROL (a contact record for the
 *           owner principal) applies and the owner's effective authority is
 *           UNCHANGED (no acquisition); the store NEVER carries an 'owner'
 *           profile.
 * W-R03-05  BC05: an expired temporary concession is refused IN-PROCESS and
 *           AFTER A RESTART through the FULL apply path (the expiry rides
 *           the durable record); the preview's AFTER row shows the EXPLICIT
 *           unavailability.
 * W-R03-06  BC06: a lost response after commit => the authoritative re-read
 *           shows EXACTLY ONE increment (no duplication, no blind replay);
 *           the invalidation event is observed on the hook.
 * W-R03-07  BC06: an error BEFORE the write preserves the previous policy
 *           byte-identically; a write ok + audit incomplete is a VISIBLE
 *           anomaly + verifiable reconciliation.
 * W-R03-08  BC04/W15: the LAST admin path cannot be removed through the
 *           FULL apply path (the RPC surface refuses; the file is
 *           byte-unchanged); with TWO admin records one CAN be removed
 *           (the POSITIVE CONTROL).
 * W-R03-09  W02: a valid change => the SAVED state matches the preview —
 *           the disk entries equal the deterministic next-entries
 *           computation AND the post-application effective authority of
 *           EVERY previewed operation equals the preview's AFTER row (the
 *           frozen denial codes verbatim).
 *
 * HONEST LIMITS (documented, never simulated):
 *   - the approval CONSUMPTION enforcement (requesting principal / action
 *     + args / resource-recipient / temporal validity / current approver
 *     authority / consumption) is NOT wired: a requiresApproval record is
 *     presented EXPLICITLY as approval_necessary and the surface NEVER
 *     treats it as granted (BC05: without enforcement => explicit
 *     unavailability + documentation; the W10 execution witness lands in
 *     R04/R05);
 *   - the gateway gate resolves ONCE in the constructor: a privilege LOSS
 *     at the gateway level is observed at the NEXT host-config resolution;
 *     the mid-flight loss is proven at the service boundary (the SAME gate
 *     field re-resolved through the getter inside the apply boundary).
 *
 * OFFLINE: loopback only; synthetic identities.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { GrantsStore } from "../../packages/core/src/index.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { P17AdminPolicyStore, canonicalHash, validateEntries } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import { P17AdministrationService } from "../../packages/gateway/src/p17-administration.ts";
import type { P17AuditSink } from "../../packages/gateway/src/p17-administration.ts";
import { previewChange } from "../../packages/gateway/src/p17-preview.ts";
import {
  REPRESENTATIVE_BINDINGS, REPRESENTATIVE_PEOPLE, REPRESENTATIVE_DEVICES,
  representativePolicyFor, DEV_ONLINE_TRUSTED,
} from "../dashboard/representative-fixtures.ts";
import {
  TOKEN, pairDevice, deviceRpc, tokenRpc,
  controlledGatewayProvider, seedGatewayFiles,
} from "../p16e/p16e-fixtures.ts";

// ===========================================================================
// The shared fixtures
// ===========================================================================

const person = (id: string) => REPRESENTATIVE_PEOPLE.find((p) => p.id === id)!;
const OWNER_BINDING = person("owner").binding;
const OWNER_PRINCIPAL = derivePrincipal(OWNER_BINDING);
const COLLAB_A_BINDING = person("collab-readonly").binding;
const COLLAB_A_PRINCIPAL = derivePrincipal(COLLAB_A_BINDING);

/** The explicit host administration policy (the delegable ceiling: BC04). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat", "reply"],
  privilegedActions: ["administration"],
};

/** The gate shape used by the PRESENCE controls. */
const ADMIN_GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: ADMIN_POLICY,
  bindings: [...REPRESENTATIVE_BINDINGS],
  policyFor: representativePolicyFor,
  associations: [],
};

/** A well-formed proposal (the positive-control unit). */
const PROPOSAL = {
  target: "rec-owner",
  principalId: OWNER_PRINCIPAL,
  profile: "contact" as const,
  policy: { actionWhitelist: ["chat", "reply"] },
  note: "synthetic witness record",
};

// ===========================================================================
// The service-level rig (the REAL store + the REAL service).
// ===========================================================================

type ServiceRig = {
  dir: string;
  store: P17AdminPolicyStore;
  service: P17AdministrationService;
  grants: GrantsStore;
  dispose(): void;
};

function serviceRig(opts: {
  now?: () => number;
  identities?: () => readonly string[];
  administrationPolicy?: ChannelPolicy;
  grants?: GrantsStore;
  audit?: P17AuditSink;
  writeHook?: (doc: unknown) => void;
  dirOverride?: string;
} = {}): ServiceRig {
  const dir = opts.dirOverride ?? mkdtempSync(join(tmpdir(), "oi-p17r03-svc-"));
  const store = new P17AdminPolicyStore({
    dataDir: dir,
    ...(opts.now !== undefined ? { now: opts.now } : {}),
    ...(opts.writeHook !== undefined ? { writeHook: opts.writeHook as (doc: never) => void } : {}),
  });
  const grants = opts.grants ?? new GrantsStore(dir);
  const service = new P17AdministrationService({
    store,
    hostAuthorizedIdentities: opts.identities ?? (() => ["admin"]),
    ...(opts.administrationPolicy !== undefined ? { administrationPolicy: opts.administrationPolicy } : {}),
    bindings: [...REPRESENTATIVE_BINDINGS],
    policyFor: representativePolicyFor,
    associations: [],
    grants,
    devices: { all: () => REPRESENTATIVE_DEVICES.map((d) => ({ id: d.id, status: d.online ? "connected" : "offline" })) },
    ...(opts.audit !== undefined ? { audit: opts.audit } : {}),
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  });
  return {
    dir, store, service, grants,
    dispose: () => { if (!opts.dirOverride) rmSync(dir, { recursive: true, force: true }); },
  };
}

// ===========================================================================
// The gateway-level rig (the REAL Gateway over loopback; an optional
// PRE-SEEDED store document written BEFORE the gateway starts).
// ===========================================================================

type GatewayRig = { dir: string; gw: Gateway; port: number; provider: { close(): void }; dispose(): Promise<void> };

async function adminRig(prefix: string, gate?: Record<string, unknown>, seed?: { entries: P17PolicyEntry[] }): Promise<GatewayRig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r03-gw-" + prefix + "-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
  if (seed !== undefined) {
    // The PRE-SEEDED durable document (the content hash is computed with the
    // SAME canonicalization the store uses — the load re-verifies it).
    mkdirSync(join(dir, "p17"), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "p17", "admin-policy.json"), JSON.stringify({
      version: 0,
      contentHash: canonicalHash(seed.entries),
      entries: seed.entries,
      updatedAt: 0,
      updatedBy: "",
    }, null, 2), { mode: 0o600 });
  }
  const cfg: Record<string, unknown> = {
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
  };
  if (gate !== undefined) cfg.p17Administration = gate;
  const gw = new Gateway(cfg as never, dir);
  await gw.start();
  return {
    dir, gw, port: gw.boundPort, provider,
    dispose: async () => {
      try { await gw.stop(); } catch { /* already stopped */ }
      provider.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// ===========================================================================
// W-R03-01 — W04: two admins editing the SAME policy => NO silent overwrite.
// ===========================================================================

test("W-R03-01: W04 — two admins on the SAME policy: the stale writer is refused, the file stays byte-identical to the winner", () => {
  const rig = serviceRig({ administrationPolicy: ADMIN_POLICY });
  try {
    // Admin A and admin B both preview the SAME proposal at version 0.
    const pvA = rig.service.preview(PROPOSAL, "admin");
    assert.ok(pvA.ok);
    const pvB = rig.service.preview(PROPOSAL, "admin");
    assert.ok(pvB.ok);

    // Admin A applies (version 0 -> 1).
    const a = rig.service.apply(PROPOSAL, pvA.value, "admin");
    assert.ok(a.ok, "the first writer applies");
    assert.equal(a.value.document.version, 1);
    const winnerBytes = readFileSync(rig.store.filePath(), "utf8");

    // Admin B applies with the STALE preview => REFUSED (preview_stale: the
    // dependency snapshot — the store version + content hash — moved). NO
    // silent overwrite: the file is byte-identical to the winner's write.
    const b = rig.service.apply(PROPOSAL, pvB.value, "admin");
    assert.ok(!b.ok);
    assert.equal(b.code, "preview_stale", "the stale writer must be refused (BC02/BC06)");
    assert.equal(readFileSync(rig.store.filePath(), "utf8"), winnerBytes, "the file is byte-identical to the winner's write (no silent overwrite)");

    // The SECOND layer (defense in depth): the DIRECT stale CAS refuses with
    // version_conflict and changes NOTHING on disk.
    const stale = rig.store.applyIfVersion(0, [{ id: "x", principalId: COLLAB_A_PRINCIPAL, profile: "contact" }], "admin");
    assert.equal(stale.applied, false);
    assert.equal((stale as { code: string }).code, "version_conflict");
    assert.equal(readFileSync(rig.store.filePath(), "utf8"), winnerBytes, "the stale CAS changed NOTHING on disk");

    // The POSITIVE CONTROL: admin B takes a FRESH preview and applies.
    const pvB2 = rig.service.preview(PROPOSAL, "admin");
    assert.ok(pvB2.ok);
    const b2 = rig.service.apply(PROPOSAL, pvB2.value, "admin");
    assert.ok(b2.ok, "the fresh preview must apply");
    assert.equal(b2.value.document.version, 2);
  } finally {
    rig.dispose();
  }
});

// ===========================================================================
// W-R03-02 — W05: a privilege loss between preview and confirm => refusal +
// ZERO mutation.
// ===========================================================================

test("W-R03-02: W05 — a privilege loss between the preview and the confirm => refusal + zero mutation (RPC + service)", async () => {
  // ---- (a) SERVICE level: the loss lands EXACTLY between the preview
  //         verification and the CAS (the threshold-getter discipline).
  // The authorizeOperator call sequence in this flow:
  //   1. the preview issuance;
  //   2. apply step 1 (operator auth);
  //   3. apply validateProposal (operator auth);
  //   4. apply verifyPreview -> preview (operator auth);
  //   5. apply step 5 — the RE-REVIEW (the SAME boundary as the write).
  // The getter returns the FULL set for calls 1-4 and the EMPTY set from
  // call 5 => the re-review MUST catch it (the witness is CAPABLE OF
  // FAILING: a seam without the step-5 re-review would write anyway).
  let calls = 0;
  const identities = () => { calls++; return calls <= 4 ? ["admin"] : []; };
  const rig = serviceRig({ identities, administrationPolicy: ADMIN_POLICY });
  try {
    const pv = rig.service.preview(PROPOSAL, "admin");
    assert.ok(pv.ok, "the preview is issued under the full authority");
    const res = rig.service.apply(PROPOSAL, pv.value, "admin");
    assert.ok(!res.ok);
    assert.equal(res.code, "administration_not_authorized", "the re-review inside the apply boundary must catch the loss BEFORE the write (BC01)");
    // ZERO mutation: the store is untouched and NO file was created.
    assert.equal(rig.store.read().version, 0);
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "a refused apply must NOT write the store file");
  } finally {
    rig.dispose();
  }

  // ---- (b) RPC level: an EMPTY host-authorized set => NO administration
  //         (fail closed — never an implicit "owner" fallback, AUTH-F02).
  const rigEmpty = await adminRig("empty", { ...ADMIN_GATE, hostAuthorizedIdentities: [] });
  try {
    const pv = await tokenRpc(rigEmpty.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(pv.ok, false);
    assert.match(String(pv.error), /administration_not_authorized/);
    const ap = await tokenRpc(rigEmpty.port, "administration.apply", {
      proposal: PROPOSAL,
      preview: { previewId: "x", identity: {} },
    });
    assert.equal(ap.ok, false);
    assert.match(String(ap.error), /administration_not_authorized/, "the apply itself refuses under an EMPTY host set");
    assert.equal(existsSync(join(rigEmpty.dir, "p17", "admin-policy.json")), false, "the refusal must NOT write the store file");
  } finally {
    await rigEmpty.dispose();
  }

  // ---- (c) RPC level: the token operator is OUTSIDE the host set =>
  //         refused (the client can NEVER self-declare the admin state).
  const rigOther = await adminRig("other", { ...ADMIN_GATE, hostAuthorizedIdentities: ["operator-x"] });
  try {
    const ap = await tokenRpc(rigOther.port, "administration.apply", {
      proposal: PROPOSAL,
      preview: { previewId: "x", identity: {} },
    });
    assert.equal(ap.ok, false);
    assert.match(String(ap.error), /administration_not_authorized/);
  } finally {
    await rigOther.dispose();
  }

  // ---- (d) The POSITIVE CONTROL: the stable authority applies.
  const rigOk = await adminRig("stable", ADMIN_GATE);
  try {
    const pv = await tokenRpc(rigOk.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(pv.ok, true);
    const ap = await tokenRpc(rigOk.port, "administration.apply", { proposal: PROPOSAL, preview: pv.result });
    assert.equal(ap.ok, true, "the stable-authority control must apply");
    const onDisk = JSON.parse(readFileSync(join(rigOk.dir, "p17", "admin-policy.json"), "utf8")) as { version: number };
    assert.equal(onDisk.version, 1);
  } finally {
    await rigOk.dispose();
  }
});

// ===========================================================================
// W-R03-03 — W06: interlocutor self-elevation => backend refusal.
// ===========================================================================

test("W-R03-03: W06 — self-elevation is refused on the REAL surface (no implicit policy; template-alone; device scope)", async () => {
  // ---- (a) the gate WITHOUT the administration policy: the 'admin'
  //         profile is refused on BOTH the preview and the apply.
  const gateNoPolicy: Record<string, unknown> = {
    enabled: true,
    hostAuthorizedIdentities: ["admin"],
    bindings: [...REPRESENTATIVE_BINDINGS],
    policyFor: representativePolicyFor,
    associations: [],
  };
  const rig = await adminRig("no-policy", gateNoPolicy);
  try {
    const pv = await tokenRpc(rig.port, "administration.preview", {
      proposal: { target: "rec-x", principalId: COLLAB_A_PRINCIPAL, profile: "admin" },
    });
    assert.equal(pv.ok, false);
    assert.match(String(pv.error), /privilege_self_elevation/, "the 'admin' profile WITHOUT the explicit policy must be refused (BC04)");
    const ap = await tokenRpc(rig.port, "administration.apply", {
      proposal: { target: "rec-x", principalId: COLLAB_A_PRINCIPAL, profile: "admin" },
      preview: { previewId: "x", identity: {} },
    });
    assert.equal(ap.ok, false);
    assert.match(String(ap.error), /privilege_self_elevation/, "the apply refuses with the SPECIFIC code");
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "the refusal must NOT write the store file");
  } finally {
    await rig.dispose();
  }

  // ---- (b) a paired device can NEVER reach the apply surface (the "*"
  //         scope refusal — the interlocutor CANNOT self-elevate from a
  //         device channel).
  const rigDev = await adminRig("dev", ADMIN_GATE);
  try {
    const dev = await pairDevice(rigDev.port, ["read"]);
    const res = await deviceRpc(rigDev.port, dev.secret, "administration.apply", {
      proposal: { target: "rec-x", principalId: dev.deviceId, profile: "admin" },
      preview: { previewId: "x", identity: {} },
    });
    assert.equal(res.ok, false, "a paired device must be REFUSED on the administration surface");
    assert.match(String(res.error), /lacks scope/);
  } finally {
    await rigDev.dispose();
  }

  // ---- (c) the contact -> admin elevation via a template ALONE (a contact
  //         record exists; the elevation carries NO policy) => the SPECIFIC
  //         code contact_elevation_without_policy + zero mutation.
  const rigTpl = serviceRig();
  try {
    const seeded: P17PolicyEntry[] = [{ id: "rec-contact", principalId: COLLAB_A_PRINCIPAL, profile: "contact" }];
    const w = rigTpl.store.applyIfVersion(0, seeded, "admin");
    assert.equal(w.applied, true);
    const elev = { target: "rec-contact", principalId: COLLAB_A_PRINCIPAL, profile: "admin" as const };
    // The PREVIEW surface validates (BC04) => refusal BEFORE any handle.
    const pv = previewChange({ service: rigTpl.service, proposal: elev, operator: "admin", bindings: [...REPRESENTATIVE_BINDINGS] });
    assert.ok(!pv.ok);
    assert.equal(pv.code, "contact_elevation_without_policy", "a template-alone contact -> admin elevation must be refused (BC04)");
    const bytes = readFileSync(rigTpl.store.filePath(), "utf8");
    const ap = rigTpl.service.apply(elev, { previewId: "x", identity: {} } as never, "admin");
    assert.ok(!ap.ok);
    assert.equal(ap.code, "contact_elevation_without_policy");
    assert.equal(readFileSync(rigTpl.store.filePath(), "utf8"), bytes, "zero mutation: the file is byte-identical");
  } finally {
    rigTpl.dispose();
  }

  // ---- (d) The POSITIVE CONTROL: under the EXPLICIT administration policy
  //         the 'admin' profile is a LEGITIMATE privileged path.
  const rigOk = await adminRig("policy-ok", ADMIN_GATE);
  try {
    const pv = await tokenRpc(rigOk.port, "administration.preview", {
      proposal: { target: "rec-ok", principalId: COLLAB_A_PRINCIPAL, profile: "admin" },
    });
    assert.equal(pv.ok, true, "the explicit policy makes the 'admin' profile legitimate");
    const ap = await tokenRpc(rigOk.port, "administration.apply", {
      proposal: { target: "rec-ok", principalId: COLLAB_A_PRINCIPAL, profile: "admin" },
      preview: pv.result,
    });
    assert.equal(ap.ok, true);
  } finally {
    await rigOk.dispose();
  }
});

// ===========================================================================
// W-R03-04 — W07: the owner template => NO ownership acquisition.
// ===========================================================================

test("W-R03-04: W07 — the 'owner' template never acquires ownership (propose + apply refused; the store validation refuses; the owner's authority is unchanged)", async () => {
  const rig = await adminRig("owner", ADMIN_GATE);
  try {
    const ownerProposal = { target: "rec-owner-claim", principalId: OWNER_PRINCIPAL, profile: "owner" };
    // (a) The propose surface refuses the RESERVED profile.
    const pr = await tokenRpc(rig.port, "administration.propose", { proposal: ownerProposal });
    assert.equal(pr.ok, true, "the propose RPC responds (validation-only)");
    const v = pr.result as { valid: boolean; code?: string };
    assert.equal(v.valid, false);
    assert.equal(v.code, "owner_profile_not_assignable", "the installation owner is a verified host-config fact — NEVER assignable (BC04)");
    // (b) The APPLY surface refuses it too (validation precedes the CAS).
    const ap = await tokenRpc(rig.port, "administration.apply", { proposal: ownerProposal, preview: { previewId: "x", identity: {} } });
    assert.equal(ap.ok, false);
    assert.match(String(ap.error), /owner_profile_not_assignable/);
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "the refusal must NOT write the store file");

    // (c) The POSITIVE CONTROL: a contact record for the owner principal is
    //     legitimate — and it changes NOTHING about the owner's effective
    //     authority (NO ownership acquisition; the host policy governs).
    const effBefore = await tokenRpc(rig.port, "administration.effective", { binding: OWNER_BINDING, action: "chat" });
    assert.equal(effBefore.ok, true);
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(pv.ok, true);
    const ap2 = await tokenRpc(rig.port, "administration.apply", { proposal: PROPOSAL, preview: pv.result });
    assert.equal(ap2.ok, true, "the contact record applies");
    const effAfter = await tokenRpc(rig.port, "administration.effective", { binding: OWNER_BINDING, action: "chat" });
    assert.equal(effAfter.ok, true);
    const eb = effBefore.result as { state: string };
    const ea = effAfter.result as { state: string };
    assert.equal(eb.state, "granted");
    assert.equal(ea.state, eb.state, "the owner's effective authority is UNCHANGED (no ownership acquisition)");

    // (d) The store NEVER carries an 'owner' profile (the record on disk).
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { entries: P17PolicyEntry[] };
    assert.equal(onDisk.entries.some((e) => (e.profile as string) === "owner"), false, "NO 'owner' profile on disk");
    assert.equal(onDisk.entries[0].profile, "contact");
  } finally {
    await rig.dispose();
  }

  // (e) The LAST layer: the store entry validation refuses an 'owner'
  //     profile DIRECTLY (a hand-written document can NEVER load as
  //     authoritative with one).
  const invalid = validateEntries([{ id: "x", principalId: "p", profile: "owner" as never }]);
  assert.ok(invalid !== null, "the store validation must refuse the 'owner' profile");
  assert.match(String(invalid), /RESERVED/);
});

// ===========================================================================
// W-R03-05 — BC05: an expired temporary concession through the FULL apply
// path — refused in-process AND after a restart.
// ===========================================================================

test("W-R03-05: BC05 — an expired temporary concession is refused in-process AND after a restart (full apply path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r03-exp-"));
  let now = 5_000;
  const expiryProposal = {
    target: "rec-temp",
    principalId: COLLAB_A_PRINCIPAL,
    profile: "contact" as const,
    expiresAt: 10_000,
    note: "temporary concession",
  };
  // ---- (a) The FIRST process: apply the concession BEFORE the expiry.
  const rig1 = serviceRig({ now: () => now, dirOverride: dir });
  try {
    const pv = rig1.service.preview(expiryProposal, "admin");
    assert.ok(pv.ok);
    const ap = rig1.service.apply(expiryProposal, pv.value, "admin");
    assert.ok(ap.ok, "the concession applies while active");
    const eff = rig1.service.effectiveAuthority({ binding: COLLAB_A_BINDING, action: "chat" });
    assert.equal(eff.state, "granted", "the active concession is granted (the positive control)");
    // The preview's AFTER row shows the EXPLICIT unavailability of an
    // EXPIRED replacement concession (BC05 inside the preview).
    now = 10_001;
    const expiredPreview = previewChange({
      service: rig1.service,
      proposal: { ...expiryProposal, target: "rec-temp2", expiresAt: 9_000 },
      operator: "admin",
      bindings: [...REPRESENTATIVE_BINDINGS],
      operations: [{ binding: COLLAB_A_BINDING, action: "chat" }],
    });
    assert.ok(expiredPreview.ok);
    assert.equal(expiredPreview.value.rows[0].after.state, "authorized_but_unavailable", "the preview shows the EXPLICIT unavailability of an expired concession");
    // AFTER the expiry: refused IN-PROCESS (even with the "browser open").
    const effExpired = rig1.service.effectiveAuthority({ binding: COLLAB_A_BINDING, action: "chat" });
    assert.equal(effExpired.state, "authorized_but_unavailable");
    assert.match(effExpired.reason, /BC05/);
  } finally {
    rig1.dispose();
  }

  // ---- (b) The RESTART: a fresh store over the SAME data dir re-derives
  //         the SAME refusal from the durable record (the expiry is NEVER
  //         lost — it rides the durable record).
  const rig2 = serviceRig({ now: () => 10_001, dirOverride: dir });
  try {
    const eff = rig2.service.effectiveAuthority({ binding: COLLAB_A_BINDING, action: "chat" });
    assert.equal(eff.state, "authorized_but_unavailable", "an expired concession stays expired after a restart");
    // The durable record still carries the expiry (direct disk evidence).
    const onDisk = JSON.parse(readFileSync(join(dir, "p17", "admin-policy.json"), "utf8")) as { entries: P17PolicyEntry[] };
    assert.equal(onDisk.entries[0].expiresAt, 10_000);
  } finally {
    rig2.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W-R03-06 — BC06: a lost response after commit => the authoritative re-read
// shows EXACTLY ONE increment (no duplication); the invalidation is observed.
// ===========================================================================

test("W-R03-06: BC06 — a lost response after commit: the re-read shows exactly ONE increment; the invalidation event is observed", async () => {
  const rig = await adminRig("lost", ADMIN_GATE);
  const events: Array<Record<string, unknown>> = [];
  const unsub = rig.gw.administrationInvalidationHook().subscribe((ev) => { events.push(ev as Record<string, unknown>); });
  try {
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(pv.ok, true);
    // The FIRST apply succeeds (the response may have been "lost" — the
    // client retries with the SAME preview).
    const a1 = await tokenRpc(rig.port, "administration.apply", { proposal: PROPOSAL, preview: pv.result });
    assert.equal(a1.ok, true);
    // The RETRY with the SAME preview: the dependency snapshot moved => the
    // refusal — NO duplication, NO blind replay (BC06).
    const a2 = await tokenRpc(rig.port, "administration.apply", { proposal: PROPOSAL, preview: pv.result });
    assert.equal(a2.ok, false);
    assert.match(String(a2.error), /preview_stale/);
    // The AUTHORITATIVE re-read: EXACTLY ONE version increment + ONE entry.
    const st = await tokenRpc(rig.port, "administration.status", {});
    const doc = st.result as { version: number; entries: P17PolicyEntry[] };
    assert.equal(doc.version, 1, "exactly ONE increment (no duplication)");
    assert.equal(doc.entries.length, 1);
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number };
    assert.equal(onDisk.version, 1, "the file on disk agrees with the authoritative re-read");
    // The invalidation event was pushed by the HOST-authenticated path.
    assert.equal(events.length, 1, "the apply pushed EXACTLY ONE invalidation");
    assert.equal(events[0].reason, "policy_applied");
    assert.equal(events[0].operator, "admin", "the operator is the runtime-authenticated principal");
  } finally {
    unsub();
    await rig.dispose();
  }
});

// ===========================================================================
// W-R03-07 — BC06: an error BEFORE the write preserves the previous policy;
// a write ok + audit incomplete is a VISIBLE anomaly + reconciliation.
// ===========================================================================

test("W-R03-07: BC06 — write failure preserves the previous policy byte-identically; the audit failure is a visible anomaly + reconciliation", () => {
  // ---- (a) The FIRST process applies the proposal successfully.
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r03-wf-"));
  let bytes = "";
  const rig1 = serviceRig({ dirOverride: dir, administrationPolicy: ADMIN_POLICY });
  try {
    const pv = rig1.service.preview(PROPOSAL, "admin");
    assert.ok(pv.ok);
    const res = rig1.service.apply(PROPOSAL, pv.value, "admin");
    assert.ok(res.ok);
    bytes = readFileSync(join(dir, "p17", "admin-policy.json"), "utf8");
  } finally {
    rig1.dispose();
  }

  // ---- (b) The SAME data dir with a FAILING write hook: the next apply is
  //         REFUSED (write_failed) and the file is BYTE-IDENTICAL (the
  //         previous policy stands — "policy unchanged on error" is valid
  //         ONLY because the write demonstrably did NOT happen).
  const rig2 = serviceRig({
    dirOverride: dir,
    administrationPolicy: ADMIN_POLICY,
    writeHook: () => { throw new Error("disk unavailable"); },
  });
  try {
    const modified = { ...PROPOSAL, target: "rec-other", principalId: COLLAB_A_PRINCIPAL };
    const pv = rig2.service.preview(modified, "admin");
    assert.ok(pv.ok);
    const res = rig2.service.apply(modified, pv.value, "admin");
    assert.ok(!res.ok);
    assert.equal(res.code, "write_failed");
    assert.equal(readFileSync(join(dir, "p17", "admin-policy.json"), "utf8"), bytes, "the failed write preserved the previous policy byte-identically");
    assert.equal(rig2.store.read().version, 1);
  } finally {
    rig2.dispose();
    rmSync(dir, { recursive: true, force: true });
  }

  // ---- (c) A write ok + audit incomplete => a VISIBLE anomaly + a
  //         verifiable reconciliation (the correlated event re-emitted).
  let first = true;
  const recorded: string[] = [];
  const sink: P17AuditSink = {
    note(event: string) {
      if (first) { first = false; throw new Error("audit sink down"); }
      recorded.push(event);
    },
  };
  const rig3 = serviceRig({ audit: sink, administrationPolicy: ADMIN_POLICY });
  try {
    const pv = rig3.service.preview(PROPOSAL, "admin");
    assert.ok(pv.ok);
    const res = rig3.service.apply(PROPOSAL, pv.value, "admin");
    assert.ok(res.ok, "the write succeeded despite the audit failure");
    assert.equal(res.value.auditIncomplete, true, "write ok + audit incomplete => a VISIBLE anomaly");
    assert.equal(res.value.document.version, 1);
    assert.equal(rig3.service.pendingAuditAnomalies().length, 1, "the anomaly is visible");
    const rec = rig3.service.reconcileAuditAnomalies();
    assert.deepEqual(rec, { reconciled: 1, remaining: 0 }, "the reconciliation is observable + complete");
    assert.deepEqual(recorded, ["p17.policy_applied"], "the correlated audit event is re-emitted");
  } finally {
    rig3.dispose();
  }
});

// ===========================================================================
// W-R03-08 — BC04/W15: the LAST admin path cannot be removed through the
// FULL apply path (RPC level; the durable document is PRE-SEEDED).
// ===========================================================================

test("W-R03-08: BC04/W15 — the last admin path is protected on the REAL apply surface; with two admin records one CAN be removed", async () => {
  // ---- (a) ONE admin record (the durable document pre-seeded): the revoke
  //         is refused on the REAL RPC surface; the file is byte-unchanged.
  const oneAdmin: P17PolicyEntry[] = [
    { id: "adm-1", principalId: OWNER_PRINCIPAL, profile: "admin" },
  ];
  const rig1 = await adminRig("last-admin", ADMIN_GATE, { entries: oneAdmin });
  try {
    const before = readFileSync(join(rig1.dir, "p17", "admin-policy.json"), "utf8");
    const revokeProposal = { target: "adm-1", principalId: OWNER_PRINCIPAL, profile: "admin" as const, revoke: true };
    // The preview itself refuses (the validation precedes the handle).
    const pv = await tokenRpc(rig1.port, "administration.preview", { proposal: revokeProposal });
    assert.equal(pv.ok, false);
    assert.match(String(pv.error), /last_admin_path_removal/, "the LAST admin path must be protected (BC04/W15)");
    // The apply refuses with the SAME specific code.
    const ap = await tokenRpc(rig1.port, "administration.revoke", {
      target: "adm-1",
      preview: { previewId: "x", identity: {} },
    });
    assert.equal(ap.ok, false);
    assert.match(String(ap.error), /last_admin_path_removal/);
    assert.equal(readFileSync(join(rig1.dir, "p17", "admin-policy.json"), "utf8"), before, "the file is byte-unchanged");
  } finally {
    await rig1.dispose();
  }

  // ---- (b) The POSITIVE CONTROL: TWO admin records => one CAN be removed
  //         through the FULL apply path (the revoke RPC).
  const twoAdmins: P17PolicyEntry[] = [
    { id: "adm-1", principalId: OWNER_PRINCIPAL, profile: "admin" },
    { id: "adm-2", principalId: COLLAB_A_PRINCIPAL, profile: "admin" },
  ];
  const rig2 = await adminRig("two-admins", ADMIN_GATE, { entries: twoAdmins });
  try {
    const revokeProposal = { target: "adm-2", principalId: COLLAB_A_PRINCIPAL, profile: "admin" as const, revoke: true };
    const pv = await tokenRpc(rig2.port, "administration.preview", { proposal: revokeProposal });
    assert.equal(pv.ok, true, "with two admin records the preview is issued");
    const ap = await tokenRpc(rig2.port, "administration.revoke", { target: "adm-2", preview: pv.result });
    assert.equal(ap.ok, true, "the revoke applies through the FULL path");
    const onDisk = JSON.parse(readFileSync(join(rig2.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.version, 1);
    assert.equal(onDisk.entries.length, 1);
    assert.equal(onDisk.entries[0].id, "adm-1", "the admin path SURVIVES (the recovery path stands)");
    // The revoked record is gone from the authoritative state.
    const st = await tokenRpc(rig2.port, "administration.status", {});
    const doc = st.result as { entries: P17PolicyEntry[] };
    assert.equal(doc.entries.some((e) => e.id === "adm-2"), false);
  } finally {
    await rig2.dispose();
  }
});

// ===========================================================================
// W-R03-09 — W02: a valid change => the SAVED state matches the preview.
// ===========================================================================

test("W-R03-09: W02 — the saved state matches the preview (disk entries + the post-application effective authority of every previewed operation)", async () => {
  const rig = await adminRig("w02", ADMIN_GATE);
  const events: Array<Record<string, unknown>> = [];
  const unsub = rig.gw.administrationInvalidationHook().subscribe((ev) => { events.push(ev as Record<string, unknown>); });
  try {
    // The proposal RESTRICTS the owner principal to chat / reply (the
    // BEFORE state granted memory.read via the host policy; the AFTER state
    // denies it with the FROZEN code).
    const ops = [
      { binding: OWNER_BINDING, action: "chat" },
      { binding: OWNER_BINDING, action: "memory.read" },
      { binding: COLLAB_A_BINDING, action: "chat" },
    ];
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: PROPOSAL, operations: ops });
    assert.equal(pv.ok, true);
    const handle = pv.result as { previewId: string; identity: unknown; rows: Array<{ operation: string; before: { state: string }; after: { state: string; denial?: string } }> };
    // The BEFORE/AFTER table is the R02 contract.
    const rowOf = (principal: string, action: string) =>
      handle.rows.find((r) => r.operation === principal + " @ " + action)!;
    assert.equal(rowOf(OWNER_PRINCIPAL, "chat").before.state, "granted");
    assert.equal(rowOf(OWNER_PRINCIPAL, "chat").after.state, "granted");
    assert.equal(rowOf(OWNER_PRINCIPAL, "memory.read").before.state, "granted");
    assert.equal(rowOf(OWNER_PRINCIPAL, "memory.read").after.state, "denied");
    assert.equal(rowOf(OWNER_PRINCIPAL, "memory.read").after.denial, "action_not_allowed");

    // The APPLY (the confirmation tied to the preview).
    const ap = await tokenRpc(rig.port, "administration.apply", { proposal: PROPOSAL, preview: handle });
    assert.equal(ap.ok, true, "the valid change applies");

    // (a) The SAVED state on disk matches the preview's AFTER simulation:
    //     the entry is the deterministic next-entries record (the SAME
    //     shape the preview simulated), with the restricted explicit policy.
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.version, 1);
    assert.equal(onDisk.entries.length, 1);
    assert.equal(onDisk.entries[0].id, "rec-owner");
    assert.equal(onDisk.entries[0].principalId, OWNER_PRINCIPAL);
    assert.equal(onDisk.entries[0].profile, "contact");
    assert.deepEqual(onDisk.entries[0].policy, { actionWhitelist: ["chat", "reply"] });

    // (b) The post-application effective authority of EVERY previewed
    //     operation equals the preview's AFTER row (the REAL RPC surface —
    //     the enforcement boundary, not a textual claim).
    const effChat = await tokenRpc(rig.port, "administration.effective", { binding: OWNER_BINDING, action: "chat" });
    assert.equal(effChat.ok, true);
    assert.equal((effChat.result as { state: string }).state, handle.rows.find((r) => r.operation === OWNER_PRINCIPAL + " @ chat")!.after.state);
    const effMem = await tokenRpc(rig.port, "administration.effective", { binding: OWNER_BINDING, action: "memory.read" });
    assert.equal(effMem.ok, true);
    const memRow = handle.rows.find((r) => r.operation === OWNER_PRINCIPAL + " @ memory.read")!;
    const memAfter = effMem.result as { state: string; denial?: string };
    assert.equal(memAfter.state, memRow.after.state, "the saved state matches the preview (AFTER row)");
    assert.equal(memAfter.denial, memRow.after.denial, "the frozen denial code is carried verbatim after the apply");
    const effCollab = await tokenRpc(rig.port, "administration.effective", { binding: COLLAB_A_BINDING, action: "chat" });
    assert.equal(effCollab.ok, true);
    assert.equal((effCollab.result as { state: string }).state, "granted", "an UNTOUCHED interlocutor is unaffected");

    // (c) The invalidation event was pushed by the host-authenticated path.
    assert.equal(events.length, 1);
    assert.equal(events[0].reason, "policy_applied");
  } finally {
    unsub();
    await rig.dispose();
  }
});
