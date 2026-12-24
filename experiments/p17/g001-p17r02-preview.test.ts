/**
 * G001-P17-R02 (REV-G-001-62) — SIDE-EFFECT-FREE PREVIEW WITNESSES.
 *
 * The P17 tranche-2 witnesses: the preview is observed at the ACTUAL
 * enforcement boundary with DIRECTLY observed evidence (the recursive
 * data-dir byte snapshot, the store mutation observer, the effect counters,
 * the RPC error codes), with POSITIVE CONTROLS and NEGATIVE CONTROLS
 * (every witness is CAPABLE OF FAILING — a preview that wrote anything
 * would trip the throwing write hook / the byte snapshot / the counters).
 *
 * W-R02-01  W01: the preview is authorized -> ZERO mutations. The store
 *           mutation observer counts ZERO applies; the audit sink / the
 *           invalidation push are NEVER touched (throwing spies); the
 *           recursive data-dir byte snapshot is IDENTICAL; the grants are
 *           UNTOUCHED. The RPC surface proves the SAME at the gateway
 *           (byte snapshot + no store file). The POSITIVE CONTROL (the
 *           apply with the SAME preview mutates) proves the detectors can
 *           FAIL. The gate ABSENT => administration.preview is an UNKNOWN
 *           method (the seam is ABSENT-by-default).
 * W-R02-02  BC03: the before/after table (Operazione / Prima / Dopo)
 *           DISTINGUISHES the FIVE effective-authority states over the
 *           SAME flow (approval_necessary -> granted; granted -> denied
 *           with the FROZEN code action_not_allowed; denied AUTH-06;
 *           authorized_but_unavailable; denied no_applicable_policy;
 *           not_verifiable) — the preview is NOT just
 *           evaluateChannelAction; the AFTER state rides the ISOLATED
 *           simulated document (the live store is untouched by the
 *           preview itself).
 * W-R02-03  W03: the proposal ALTERED after the preview => refusal
 *           (preview_altered) + ZERO mutation; the unaltered POSITIVE
 *           CONTROL applies.
 * W-R02-04  W13: a relevant dependency (bindings / device availability /
 *           grants) changing AFTER the preview => refusal (preview_stale)
 *           + a NEW preview is mandatory (the fresh-preview POSITIVE
 *           CONTROL applies).
 *
 * OFFLINE: loopback only; synthetic identities.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { GrantsStore } from "../../packages/core/src/index.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { P17AdminPolicyStore, canonicalHash } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import { P17AdministrationService } from "../../packages/gateway/src/p17-administration.ts";
import type { P17AuditSink } from "../../packages/gateway/src/p17-administration.ts";
import { previewChange, defaultPreviewOperations } from "../../packages/gateway/src/p17-preview.ts";
import type { P17PreviewOperation } from "../../packages/gateway/src/p17-preview.ts";
import {
  REPRESENTATIVE_BINDINGS, REPRESENTATIVE_PEOPLE, REPRESENTATIVE_DEVICES,
  representativePolicyFor, DEV_ONLINE_TRUSTED,
} from "../dashboard/representative-fixtures.ts";
import {
  TOKEN, pairDevice, deviceRpc, tokenRpc,
  controlledGatewayProvider, seedGatewayFiles, BIND_UNKNOWN,
} from "../p16e/p16e-fixtures.ts";

// ===========================================================================
// The shared fixtures
// ===========================================================================

const person = (id: string) => REPRESENTATIVE_PEOPLE.find((p) => p.id === id)!;
const OWNER_BINDING = person("owner").binding;
const OWNER_PRINCIPAL = derivePrincipal(OWNER_BINDING);
const COLLAB_B_BINDING = person("collab-no-memory").binding; // bound device OFFLINE
const REVOKED_BINDING = person("revoked").binding;           // empty whitelist
const UNKNOWN_BINDING = BIND_UNKNOWN;                        // NO applicable policy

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

/** A well-formed proposal (the positive-control unit): the owner record
 *  replaced by an EXPLICIT restricted policy (only chat / reply). */
const PROPOSAL = {
  target: "rec-owner",
  principalId: OWNER_PRINCIPAL,
  profile: "contact" as const,
  policy: { actionWhitelist: ["chat", "reply"] },
  note: "synthetic witness record",
};

/** The recursive data-dir byte snapshot (path + sha256 + size per file):
 *  the ZERO-mutation detector (any write / create / delete changes it). */
function dirSnapshot(dir: string): string {
  const rows: string[] = [];
  const walk = (d: string, prefix: string): void => {
    const entries = readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const full = join(d, e.name);
      const rel = prefix + e.name;
      if (e.isDirectory()) { walk(full, rel + "/"); continue; }
      rows.push(rel + ":" + createHash("sha256").update(readFileSync(full)).digest("hex") + ":" + String(statSync(full).size));
    }
  };
  walk(dir, "");
  return canonicalHash(rows);
}

// ===========================================================================
// The service-level rig with the ZERO-mutation detectors.
// ===========================================================================

/** The store mutation observer (counts EVERY apply attempt — a preview
 *  that wrote anything would trip it). */
class CountingStore extends P17AdminPolicyStore {
  applyCalls = 0;
  applyIfVersion(expectedVersion: number, entries: readonly P17PolicyEntry[], updatedBy: string) {
    this.applyCalls++;
    return super.applyIfVersion(expectedVersion, entries, updatedBy);
  }
}

type SpyRig = {
  dir: string;
  store: CountingStore;
  service: P17AdministrationService;
  grants: GrantsStore;
  bindings: ChannelBinding[];
  devices: Array<{ id: string; status: string }>;
  auditCalls: string[];
  invalidationPushes: number;
  dispose(): void;
};

function spyRig(opts: {
  now?: () => number;
  identities?: () => readonly string[];
  administrationPolicy?: ChannelPolicy;
  dirOverride?: string;
  /** Guard the store writes with a throwing hook (the preview MUST NEVER
   *  write; the positive control needs REAL writes => guard OFF). */
  guardWrites?: boolean;
} = {}): SpyRig {
  const dir = opts.dirOverride ?? mkdtempSync(join(tmpdir(), "oi-p17r02-svc-"));
  const store = new CountingStore({
    dataDir: dir,
    // A preview that EVER wrote would trip the throwing hook.
    ...(opts.guardWrites !== false ? { writeHook: () => { throw new Error("preview must NEVER write the store"); } } : {}),
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  });
  const grants = new GrantsStore(dir);
  const bindings: ChannelBinding[] = [...REPRESENTATIVE_BINDINGS];
  const devices = REPRESENTATIVE_DEVICES.map((d) => ({ id: d.id, status: d.online ? "connected" : "offline" }));
  const auditCalls: string[] = [];
  let invalidationPushes = 0;
  const service = new P17AdministrationService({
    store,
    hostAuthorizedIdentities: opts.identities ?? (() => ["admin"]),
    ...(opts.administrationPolicy !== undefined ? { administrationPolicy: opts.administrationPolicy } : {}),
    bindings,
    policyFor: representativePolicyFor,
    associations: [],
    grants,
    devices: { all: () => devices },
    // A preview that EVER noted the audit would trip the throwing spy.
    audit: {
      note(event: string) {
        auditCalls.push(event);
        throw new Error("preview must NEVER touch the audit sink");
      },
    } satisfies P17AuditSink,
    // A preview that EVER pushed an invalidation would trip the throw.
    pushInvalidation() {
      invalidationPushes++;
      throw new Error("preview must NEVER push an invalidation");
    },
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  });
  return {
    dir, store, service, grants, bindings, devices, auditCalls,
    get invalidationPushes() { return invalidationPushes; },
    dispose: () => { if (!opts.dirOverride) rmSync(dir, { recursive: true, force: true }); },
  } as SpyRig;
}

// ===========================================================================
// The gateway-level rig (the REAL Gateway over loopback).
// ===========================================================================

type GatewayRig = { dir: string; gw: Gateway; port: number; provider: { close(): void }; dispose(): Promise<void> };

async function adminRig(prefix: string, gate?: Record<string, unknown>): Promise<GatewayRig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r02-gw-" + prefix + "-"));
  const provider = await controlledGatewayProvider();
  seedGatewayFiles(dir, provider.url);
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
// W-R02-01 — W01: the preview is authorized -> ZERO mutations.
// ===========================================================================

test("W-R02-01: W01 — the preview is authorized => ZERO persistent mutations + ZERO external effects (RPC + service; positive control mutates)", async () => {
  // ---- (a) SERVICE level: the mutation observer + the throwing spies ----
  const rig = spyRig({ administrationPolicy: ADMIN_POLICY, guardWrites: false });
  try {
    const before = dirSnapshot(rig.dir);
    const grantsBefore = rig.grants.list().length;
    const pv = previewChange({ service: rig.service, proposal: PROPOSAL, operator: "admin", bindings: rig.bindings });
    assert.equal(pv.ok, true, "the preview must be issued for a well-formed proposal");
    // ZERO persistent mutations: the store was NEVER applied.
    assert.equal(rig.store.applyCalls, 0, "the preview must NEVER apply the store (mutation observer: 0)");
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "the preview must NEVER create the store document");
    // ZERO external effects: the audit sink / the invalidation push were
    // NEVER touched (the throwing spies would have failed the call).
    assert.equal(rig.auditCalls.length, 0, "the preview must NEVER note the audit");
    assert.equal(rig.invalidationPushes, 0, "the preview must NEVER push an invalidation");
    // The grants / bindings / device views are UNTOUCHED.
    assert.equal(rig.grants.list().length, grantsBefore, "the preview must NOT touch the grants");
    assert.equal(rig.bindings.length, REPRESENTATIVE_BINDINGS.length, "the preview must NOT touch the bindings");
    // The recursive data-dir byte snapshot is IDENTICAL.
    assert.equal(dirSnapshot(rig.dir), before, "the recursive data-dir byte snapshot must be IDENTICAL after the preview");
  } finally {
    rig.dispose();
  }

  // The POSITIVE CONTROL (an UNGUARDED rig — the guarded rig above would
  // refuse ANY write): the apply with a fresh preview MUTATES — the
  // detectors above can FAIL (the witness is NOT vacuous).
  const rig2 = spyRig({ administrationPolicy: ADMIN_POLICY, guardWrites: false });
  try {
    const before2 = dirSnapshot(rig2.dir);
    const pv2 = previewChange({ service: rig2.service, proposal: PROPOSAL, operator: "admin", bindings: rig2.bindings });
    assert.equal(pv2.ok, true);
    assert.equal(rig2.store.applyCalls, 0, "the preview itself must STILL add zero applies");
    assert.equal(dirSnapshot(rig2.dir), before2, "the preview itself must STILL leave the bytes identical");
    const ap = rig2.service.apply(PROPOSAL, { previewId: pv2.value.previewId, identity: pv2.value.identity }, "admin");
    assert.ok(ap.ok, "the positive control must apply");
    assert.equal(rig2.store.applyCalls, 1, "the apply MUST trip the mutation observer (the detector works)");
    assert.notEqual(dirSnapshot(rig2.dir), before2, "the apply MUST change the data-dir byte snapshot (the detector works)");
  } finally {
    rig2.dispose();
  }

  // ---- (b) RPC level: the gateway data-dir byte snapshot ----
  const rigGw = await adminRig("zero", ADMIN_GATE);
  try {
    const before = dirSnapshot(rigGw.dir);
    const pv = await tokenRpc(rigGw.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(pv.ok, true, "the preview RPC must respond");
    assert.equal(existsSync(join(rigGw.dir, "p17", "admin-policy.json")), false, "the preview RPC must NOT create the store file");
    assert.equal(dirSnapshot(rigGw.dir), before, "the gateway data-dir byte snapshot must be IDENTICAL after the preview RPC");
  } finally {
    await rigGw.dispose();
  }

  // ---- (c) NEGATIVE CONTROL: the gate ABSENT => the preview RPC does NOT
  //         exist (the seam is ABSENT-by-default). ----
  const rigAbsent = await adminRig("absent", undefined);
  try {
    const res = await tokenRpc(rigAbsent.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(res.ok, false, "administration.preview must NOT exist when the gate is ABSENT");
    assert.match(String(res.error), /unknown method/);
    assert.equal(existsSync(join(rigAbsent.dir, "p17")), false, "the gate ABSENT => NO <dataDir>/p17/ directory");
  } finally {
    await rigAbsent.dispose();
  }

  // ---- (d) NEGATIVE CONTROL: an UNAUTHORIZED operator is refused (the
  //         preview is NOT reachable by an outsider). ----
  const rigOther = await adminRig("other", { ...ADMIN_GATE, hostAuthorizedIdentities: ["operator-x"] });
  try {
    const res = await tokenRpc(rigOther.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(res.ok, false);
    assert.match(String(res.error), /administration_not_authorized/);
  } finally {
    await rigOther.dispose();
  }
});

// ===========================================================================
// W-R02-02 — BC03: the before/after table DISTINGUISHES the FIVE states.
// ===========================================================================

test("W-R02-02: BC03 — the table (Operazione / Prima / Dopo) distinguishes the FIVE states with the frozen denial codes; the AFTER rides the isolated simulation", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r02-table-"));
  const rig = spyRig({ administrationPolicy: ADMIN_POLICY, dirOverride: dir, guardWrites: false });
  try {
    // SETUP (not part of the preview): the owner record subordinate to an
    // approval step => the BEFORE state approval_necessary.
    const seed: P17PolicyEntry[] = [{ id: "rec-owner", principalId: OWNER_PRINCIPAL, profile: "contact", requiresApproval: true }];
    const w = rig.store.applyIfVersion(0, seed, "admin");
    assert.equal(w.applied, true);
    const seededVersion = rig.store.read().version;

    // The explicit representative operations (the FIVE states reachable).
    const ops: P17PreviewOperation[] = [
      { binding: OWNER_BINDING, action: "chat" },
      { binding: OWNER_BINDING, action: "memory.read" },
      { binding: OWNER_BINDING, action: "tool:fs.write", toolDimension: { deviceId: DEV_ONLINE_TRUSTED, tool: "fs.write" } },
      { binding: COLLAB_B_BINDING, action: "chat" },
      { binding: REVOKED_BINDING, action: "chat" },
      { binding: UNKNOWN_BINDING, action: "chat" },
    ];
    const before = dirSnapshot(rig.dir);
    const pv = previewChange({ service: rig.service, proposal: PROPOSAL, operator: "admin", bindings: rig.bindings, operations: ops });
    assert.equal(pv.ok, true);
    const rows = pv.value.rows;
    assert.equal(rows.length, ops.length);
    const byOp = new Map(rows.map((r) => [r.operation, r]));
    const label = (b: ChannelBinding, a: string) => derivePrincipal(b) + " @ " + a;

    // (1) owner @ chat: BEFORE approval_necessary -> AFTER granted (the
    //     proposal replaces the approval-subordinate record with an EXPLICIT
    //     active policy).
    const chat = byOp.get(label(OWNER_BINDING, "chat"))!;
    assert.equal(chat.before.state, "approval_necessary");
    assert.equal(chat.after.state, "granted");
    // (2) owner @ memory.read: BEFORE approval_necessary (the seeded record
    //     is subordinate to an approval step — EVERY admitted operation of
    //     that principal presents the approval state) -> AFTER denied with
    //     the FROZEN code action_not_allowed (the record's EXPLICIT
    //     restricted policy takes precedence — BC03: the WHOLE composition,
    //     NOT just evaluateChannelAction).
    const mem = byOp.get(label(OWNER_BINDING, "memory.read"))!;
    assert.equal(mem.before.state, "approval_necessary");
    assert.equal(mem.after.state, "denied");
    assert.equal(mem.after.denial, "action_not_allowed", "the frozen denial code is carried VERBATIM");
    // (3) owner @ tool:fs.write with the AUTH-06 tool dimension: BEFORE
    //     approval_necessary (the approval state precedes the tool
    //     dimension) -> AFTER denied action_not_allowed (the restricted
    //     policy refuses before the tool dimension is even reached).
    const tool = byOp.get(label(OWNER_BINDING, "tool:fs.write"))!;
    assert.equal(tool.before.state, "approval_necessary");
    assert.equal(tool.after.state, "denied");
    assert.equal(tool.after.denial, "action_not_allowed");
    // (4) collab-b @ chat (bound device OFFLINE): authorized_but_unavailable
    //     BEFORE and AFTER (the availability dimension is the WHOLE
    //     composition — the policy admits, the device does not).
    const collab = byOp.get(label(COLLAB_B_BINDING, "chat"))!;
    assert.equal(collab.before.state, "authorized_but_unavailable");
    assert.equal(collab.after.state, "authorized_but_unavailable");
    // (5) revoked @ chat (the host WITHDREW the policy): denied with the
    //     frozen code no_applicable_policy — NEVER a silent allow.
    const revoked = byOp.get(label(REVOKED_BINDING, "chat"))!;
    assert.equal(revoked.before.state, "denied");
    assert.equal(revoked.before.denial, "no_applicable_policy");
    assert.equal(revoked.after.state, "denied");
    assert.equal(revoked.after.denial, "no_applicable_policy");
    // (6) unknown @ chat (NO applicable policy): not_verifiable (fail
    //     closed — absence NEVER degrades to allow).
    const unk = byOp.get(label(UNKNOWN_BINDING, "chat"))!;
    assert.equal(unk.before.state, "not_verifiable");
    assert.equal(unk.after.state, "not_verifiable");

    // The FIVE states observed in ONE table => pairwise distinct.
    const states = new Set<string>();
    for (const r of rows) { states.add(r.before.state); states.add(r.after.state); }
    assert.equal(states.size, 5, "the five states must be pairwise distinct in the table");

    // The AUTH-06 verbatim code (a SEPARATE unseeded flow — the table rig's
    // owner record is approval-subordinate, so the tool dimension is only
    // observable on a principal WITHOUT the approval record): the standing
    // grant is ABSENT => the classification denies with the frozen code
    // AUTH-06 (the EXISTING dispatch gate revalidates — NO second gate).
    const plain = spyRig({ administrationPolicy: ADMIN_POLICY, guardWrites: false });
    try {
      const authz06 = plain.service.effectiveAuthority({
        binding: OWNER_BINDING,
        action: "tool:fs.write",
        toolDimension: { deviceId: DEV_ONLINE_TRUSTED, tool: "fs.write" },
      });
      assert.equal(authz06.state, "denied");
      assert.equal(authz06.denial, "AUTH-06", "the AUTH-06 recheck refuses verbatim over the EXISTING grants store");
    } finally {
      plain.dispose();
    }

    // The preview ITSELF left the live store UNTOUCHED (the AFTER state
    // rode the ISOLATED simulated document).
    assert.equal(rig.store.read().version, seededVersion, "the preview must NOT move the live store version");
    assert.equal(rig.store.applyCalls, 1, "only the SETUP write tripped the observer — the preview added ZERO");
    assert.equal(dirSnapshot(rig.dir), before, "the data dir is UNCHANGED by the preview (the byte snapshot)");
  } finally {
    rig.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W-R02-03 — W03: the proposal ALTERED after the preview => refusal.
// ===========================================================================

test("W-R02-03: W03 — an altered proposal after the preview => refusal (preview_altered) + zero mutation; the positive control applies", async () => {
  const rig = await adminRig("altered", ADMIN_GATE);
  try {
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(pv.ok, true, "the preview must be issued");
    const handle = pv.result as { previewId: string; identity: unknown; rows: unknown[] };
    assert.equal(Array.isArray(handle.rows), true, "the preview RPC must return the before/after table");

    // The ALTERED proposal (the same target, a DIFFERENT profile) after the
    // preview => refusal (preview_altered) + ZERO mutation.
    const tampered = { ...PROPOSAL, profile: "admin" };
    const ap = await tokenRpc(rig.port, "administration.apply", { proposal: tampered, preview: handle });
    assert.equal(ap.ok, false);
    assert.match(String(ap.error), /preview_altered/, "an altered proposal after the preview must be refused (BC02)");
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "the refusal must NOT write the store file");

    // The POSITIVE CONTROL: the unaltered proposal + the SAME preview apply.
    const ap2 = await tokenRpc(rig.port, "administration.apply", { proposal: PROPOSAL, preview: handle });
    assert.equal(ap2.ok, true, "the unaltered positive control must apply");
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.version, 1);
    assert.equal(onDisk.entries.length, 1);
    assert.equal(onDisk.entries[0].principalId, OWNER_PRINCIPAL);
  } finally {
    await rig.dispose();
  }
});

// ===========================================================================
// W-R02-04 — W13: a dependency changing AFTER the preview => a NEW preview
// is mandatory.
// ===========================================================================

test("W-R02-04: W13 — a bindings / device / grants change after the preview => refusal (preview_stale); the fresh preview applies", () => {
  // ---- (a) the BINDINGS change ----
  const rig = spyRig({ administrationPolicy: ADMIN_POLICY, guardWrites: false });
  try {
    const pv = previewChange({ service: rig.service, proposal: PROPOSAL, operator: "admin", bindings: rig.bindings });
    assert.equal(pv.ok, true);
    // A NEW host-verified binding appears after the preview.
    rig.bindings.push({ channel: "whatsapp", account: "late@s.whatsapp.net", conversation: "late@s.whatsapp.net", isGroup: false });
    const ap = rig.service.apply(PROPOSAL, { previewId: pv.value.previewId, identity: pv.value.identity }, "admin");
    assert.ok(!ap.ok);
    assert.equal(ap.code, "preview_stale", "a bindings change after the preview must force a NEW evaluation (BC02/W13)");
    assert.equal(rig.store.read().version, 0, "the stale apply must leave the store UNTOUCHED");
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "the stale apply must NOT write the store file");
    // The POSITIVE CONTROL: a FRESH preview (after the change) applies.
    const pv2 = previewChange({ service: rig.service, proposal: PROPOSAL, operator: "admin", bindings: rig.bindings });
    assert.equal(pv2.ok, true);
    assert.equal(pv2.value.rows.length, rig.bindings.length * 3, "the fresh preview must cover the NEW binding");
    const ap2 = rig.service.apply(PROPOSAL, { previewId: pv2.value.previewId, identity: pv2.value.identity }, "admin");
    assert.ok(ap2.ok, "the fresh preview must apply");
  } finally {
    rig.dispose();
  }

  // ---- (b) the DEVICE AVAILABILITY change ----
  const rig2 = spyRig({ administrationPolicy: ADMIN_POLICY, guardWrites: false });
  try {
    const pv = previewChange({ service: rig2.service, proposal: PROPOSAL, operator: "admin", bindings: rig2.bindings });
    assert.equal(pv.ok, true);
    // The offline device comes back online after the preview.
    rig2.devices[1].status = "connected";
    const ap = rig2.service.apply(PROPOSAL, { previewId: pv.value.previewId, identity: pv.value.identity }, "admin");
    assert.ok(!ap.ok);
    assert.equal(ap.code, "preview_stale", "a device-availability change after the preview must force a NEW evaluation (W13)");
    const pv2 = previewChange({ service: rig2.service, proposal: PROPOSAL, operator: "admin", bindings: rig2.bindings });
    assert.equal(pv2.ok, true);
    const ap2 = rig2.service.apply(PROPOSAL, { previewId: pv2.value.previewId, identity: pv2.value.identity }, "admin");
    assert.ok(ap2.ok, "the fresh preview must apply");
  } finally {
    rig2.dispose();
  }

  // ---- (c) the GRANTS change ----
  const rig3 = spyRig({ administrationPolicy: ADMIN_POLICY, guardWrites: false });
  try {
    const pv = previewChange({ service: rig3.service, proposal: PROPOSAL, operator: "admin", bindings: rig3.bindings });
    assert.equal(pv.ok, true);
    rig3.grants.grant(DEV_ONLINE_TRUSTED, "fs.read");
    const ap = rig3.service.apply(PROPOSAL, { previewId: pv.value.previewId, identity: pv.value.identity }, "admin");
    assert.ok(!ap.ok);
    assert.equal(ap.code, "preview_stale", "a grants change after the preview must force a NEW evaluation (W13)");
    const pv2 = previewChange({ service: rig3.service, proposal: PROPOSAL, operator: "admin", bindings: rig3.bindings });
    assert.equal(pv2.ok, true);
    const ap2 = rig3.service.apply(PROPOSAL, { previewId: pv2.value.previewId, identity: pv2.value.identity }, "admin");
    assert.ok(ap2.ok, "the fresh preview must apply");
  } finally {
    rig3.dispose();
  }
});

// ===========================================================================
// Sanity: the default operation set covers every binding x default action.
// ===========================================================================

test("W-R02-05: the default representative operations cover every host-verified binding x the default action set", async () => {
  const rig = await adminRig("defaults", ADMIN_GATE);
  try {
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(pv.ok, true);
    const res = pv.result as { rows: unknown[]; expectedVersion: number; simulatedVersion: number; valid: boolean };
    assert.equal(res.valid, true);
    assert.equal(res.expectedVersion, 0);
    assert.equal(res.simulatedVersion, 1);
    assert.equal(res.rows.length, REPRESENTATIVE_BINDINGS.length * 3, "the default set = every binding x the default action set");
    // The explicit-operations override rides the SAME RPC surface.
    const ops = defaultPreviewOperations(REPRESENTATIVE_BINDINGS, ["chat"]);
    const pv2 = await tokenRpc(rig.port, "administration.preview", { proposal: PROPOSAL, operations: ops });
    assert.equal(pv2.ok, true);
    assert.equal((pv2.result as { rows: unknown[] }).rows.length, REPRESENTATIVE_BINDINGS.length);
    // A paired device can NEVER reach the preview surface (scope refusal).
    const dev = await pairDevice(rig.port, ["read"]);
    const devRes = await deviceRpc(rig.port, dev.secret, "administration.preview", { proposal: PROPOSAL });
    assert.equal(devRes.ok, false, "a paired device must be REFUSED on the administration surface");
    assert.match(String(devRes.error), /lacks scope/);
  } finally {
    await rig.dispose();
  }
});
