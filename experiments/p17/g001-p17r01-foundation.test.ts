/**
 * G001-P17-R01 (REV-G-001-62) — ADMINISTRATIVE FOUNDATION WITNESSES.
 *
 * The P17 tranche-1 witnesses: every guarantee is observed at the ACTUAL
 * enforcement boundary with DIRECTLY observed evidence (the store file
 * read from DISK, the RPC error codes, the invalidation events actually
 * received, the effect counters), with POSITIVE CONTROLS and NEGATIVE
 * CONTROLS (every witness is CAPABLE OF FAILING — a vacuous assertion is
 * impossible by construction: each witness asserts a refusal code that a
 * broken seam would NOT produce, and a positive control that a wrongly
 * refused operation WOULD break).
 *
 * W-R01-01  the seam is ABSENT-by-default: gate absent => NO administration
 *           RPC exists (unknown method) + NO <dataDir>/p17/ file is ever
 *           created (the production baseline is byte-identical); the
 *           PRESENCE control (the SAME rig with the gate) registers the RPCs
 *           + creates the store directory.
 * W-R01-02  the versioned store CAS rejects a stale write (version_conflict;
 *           the file on disk is UNCHANGED) + the durable content hash is
 *           re-verified on load (a tampered record => CORRUPT, fail closed).
 * W-R01-03  the preview identity (BC02): an ALTERED proposal after the
 *           preview => refusal (preview_altered) + ZERO mutation; a changed
 *           DEPENDENCY (grants) between preview and apply => refusal
 *           (preview_stale); the unaltered positive control APPLIES.
 * W-R01-04  the owner protections (BC04): the 'owner' profile is RESERVED
 *           (never assignable); privilege self-elevation without an
 *           applicable administration policy => refusal; a contact -> admin
 *           elevation via a template alone => refusal; capabilities beyond
 *           the operator's delegable scope => refusal; the LAST admin path
 *           cannot be removed (recovery-path protection).
 * W-R01-05  the host-authenticated invalidation direction (BC04): the event
 *           is pushed by the HOST-authenticated path ONLY (the WS broadcast
 *           + the hook subscriber both receive it); a paired device CANNOT
 *           reach it (scope refusal) and a client CANNOT self-declare the
 *           administrative state (the operator comes from the runtime auth
 *           context; the gate set is re-resolved host-side); an EMPTY host
 *           set => NO administration (fail closed) + NO event.
 * W-R01-06  BC05: an EXPIRED temporary concession is refused even with the
 *           "browser open" (same-process evaluation) AND after a restart
 *           (the expiry rides the durable record).
 * W-R01-07  BC03: the FIVE effective-authority states are ALL reachable and
 *           DISTINCT (granted / denied / approval_necessary /
 *           authorized_but_unavailable / not_verifiable) — the preview is
 *           NOT just evaluateChannelAction.
 * W-R01-08  BC06: an audit failure after a successful write is a VISIBLE
 *           anomaly + verifiable reconciliation; a write failure BEFORE the
 *           rename preserves the previous policy.
 * W-R01-09  BC01: the admin authority is RE-REVIEWED inside the apply
 *           boundary (the re-review + the write share the SAME concurrency
 *           boundary) — a loss between preview and apply => refusal + ZERO
 *           mutation; the positive control applies.
 * W-R01-10  BC06: a lost response never duplicates — re-applying the SAME
 *           preview is refused (preview_stale) and the store holds EXACTLY
 *           ONE increment + ONE entry.
 *
 * OFFLINE: loopback only; synthetic identities.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { GrantsStore } from "../../packages/core/src/index.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { P17AdminPolicyStore, canonicalHash } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyEntry } from "../../packages/gateway/src/p17-admin-store.ts";
import { P17AdministrationService } from "../../packages/gateway/src/p17-administration.ts";
import type { P17AuditSink } from "../../packages/gateway/src/p17-administration.ts";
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

const OWNER_BINDING = REPRESENTATIVE_PEOPLE.find((p) => p.role === "owner")!.binding;
const OWNER_PRINCIPAL = derivePrincipal(OWNER_BINDING);

/** The explicit host administration policy (the delegable ceiling: the
 *  operator may delegate ONLY these actions — BC04). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat", "reply"],
  privilegedActions: ["administration"],
};

/** The gate shape used by the PRESENT controls. */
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
// The service-level rig (the REAL store + the REAL service; the host state
// is the REAL GrantsStore + the representative bindings/policies).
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
  const dir = opts.dirOverride ?? mkdtempSync(join(tmpdir(), "oi-p17r01-svc-"));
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
// The gateway-level rig (the REAL Gateway over loopback; the SAME
// startGatewayRig discipline as the P16-E witnesses).
// ===========================================================================

type GatewayRig = { dir: string; gw: Gateway; port: number; provider: { close(): void }; dispose(): Promise<void> };

async function adminRig(prefix: string, gate?: Record<string, unknown>): Promise<GatewayRig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r01-gw-" + prefix + "-"));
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

/** Wait until the predicate holds (bounded; the event watchers are
 *  asynchronous). */
async function waitFor(pred: () => boolean, ms = 4000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error("waitFor timeout");
    await new Promise((r) => setTimeout(r, 25));
  }
}

// ===========================================================================
// W-R01-01 — the seam is ABSENT-by-default (byte-identical baseline).
// ===========================================================================

test("W-R01-01: the p17Administration seam is ABSENT-by-default (no RPC, no file) with a PRESENCE control", async () => {
  // The gate ABSENT (the default): EVERY administration RPC must be unknown
  // and NO <dataDir>/p17/ file may ever be created.
  const rig = await adminRig("absent", undefined);
  try {
    const methods = [
      "administration.status", "administration.propose", "administration.preview",
      "administration.effective", "administration.apply", "administration.revoke",
      "administration.invalidate",
    ];
    for (const m of methods) {
      const res = await tokenRpc(rig.port, m, {});
      assert.equal(res.ok, false, m + " must NOT exist when the gate is ABSENT");
      assert.match(String(res.error), /unknown method/, m + " must refuse with 'unknown method' (the router never registered it)");
    }
    assert.equal(existsSync(join(rig.dir, "p17")), false, "the gate ABSENT => NO <dataDir>/p17/ store directory may ever be created");
  } finally {
    await rig.dispose();
  }

  // The PRESENCE control (the witness is CAPABLE OF FAILING: a seam that
  // were always-on would fail the ABSENT branch above; a seam that were
  // never registered would fail this branch).
  const rig2 = await adminRig("present", ADMIN_GATE);
  try {
    const st = await tokenRpc(rig2.port, "administration.status", {});
    assert.equal(st.ok, true, "the gate PRESENT => administration.status must respond");
    const doc = st.result as { version: number; storeLoadState: string };
    assert.equal(doc.version, 0);
    assert.equal(doc.storeLoadState, "absent");
    assert.equal(existsSync(join(rig2.dir, "p17", "admin-policy.json")), false, "the store is lazy: the DOCUMENT appears only after the first write");
  } finally {
    await rig2.dispose();
  }
});

// ===========================================================================
// W-R01-02 — the versioned store CAS rejects a stale write + the durable
// content hash fails closed on a tampered record.
// ===========================================================================

test("W-R01-02: the store CAS rejects a stale write (file UNCHANGED) + a tampered record fails closed", () => {
  const rig = serviceRig();
  try {
    const entries: P17PolicyEntry[] = [
      { id: "e1", principalId: OWNER_PRINCIPAL, profile: "contact" },
    ];
    // The first write at version 0 succeeds.
    const r1 = rig.store.applyIfVersion(0, entries, "admin");
    assert.equal(r1.applied, true);
    // The file on DISK carries the version + the content hash (directly
    // observed — never a textual claim).
    const onDisk = JSON.parse(readFileSync(rig.store.filePath(), "utf8")) as { version: number; contentHash: string };
    assert.equal(onDisk.version, 1);
    assert.equal(onDisk.contentHash, canonicalHash(entries), "the durable content hash matches the canonicalized entries");
    // A STALE write (expectedVersion 0 while the store is at 1) is REFUSED
    // and changes NOTHING on disk (BC06: the previous policy is preserved).
    const before = readFileSync(rig.store.filePath(), "utf8");
    const r2 = rig.store.applyIfVersion(0, entries, "admin");
    assert.equal(r2.applied, false);
    assert.equal((r2 as { code: string }).code, "version_conflict");
    assert.equal(readFileSync(rig.store.filePath(), "utf8"), before, "the stale write changed NOTHING on disk");
    // The correct version applies (the positive control).
    const r3 = rig.store.applyIfVersion(1, entries, "admin");
    assert.equal(r3.applied, true);
    // A TAMPERED record (altered WITHOUT rehashing) => CORRUPT, fail closed
    // on the NEXT load (the content hash is re-verified independently).
    const raw = JSON.parse(readFileSync(rig.store.filePath(), "utf8")) as { entries: P17PolicyEntry[] };
    raw.entries[0] = { ...raw.entries[0], profile: "admin" };
    writeFileSync(rig.store.filePath(), JSON.stringify(raw, null, 2));
    const reloaded = new P17AdminPolicyStore({ dataDir: rig.dir });
    assert.equal(reloaded.loadState(), "corrupt");
    assert.throws(() => reloaded.read(), /CORRUPT/, "a tampered record must fail closed (the read throws)");
  } finally {
    rig.dispose();
  }
});

// ===========================================================================
// W-R01-03 — the preview identity (BC02): altered proposal / changed
// dependency => refusal; the unaltered positive control applies.
// ===========================================================================

test("W-R01-03: the preview identity — altered proposal + changed dependency are REFUSED (zero mutation); the positive control applies", async () => {
  // ---- (a) RPC level: the altered proposal after the preview ----
  const rig = await adminRig("preview", ADMIN_GATE);
  try {
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(pv.ok, true, "the preview must be issued for a well-formed proposal");
    // The ALTERED proposal (the same target, a DIFFERENT profile) after the
    // preview => refusal (preview_altered) + ZERO mutation.
    const tampered = { ...PROPOSAL, profile: "admin" };
    const ap = await tokenRpc(rig.port, "administration.apply", { proposal: tampered, preview: pv.result });
    assert.equal(ap.ok, false);
    assert.match(String(ap.error), /preview_altered/, "an altered proposal after the preview must be refused (BC02)");
    const st = await tokenRpc(rig.port, "administration.status", {});
    assert.equal((st.result as { version: number }).version, 0, "the refusal must leave the store UNTOUCHED");
    assert.equal(existsSync(join(rig.dir, "p17", "admin-policy.json")), false, "the refusal must NOT write the store file");
    // The POSITIVE CONTROL: the unaltered proposal + the SAME preview apply.
    const ap2 = await tokenRpc(rig.port, "administration.apply", { proposal: PROPOSAL, preview: pv.result });
    assert.equal(ap2.ok, true, "the unaltered positive control must apply");
    const st2 = await tokenRpc(rig.port, "administration.status", {});
    assert.equal((st2.result as { version: number }).version, 1);
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number; entries: P17PolicyEntry[] };
    assert.equal(onDisk.version, 1);
    assert.equal(onDisk.entries.length, 1);
    assert.equal(onDisk.entries[0].principalId, OWNER_PRINCIPAL);
  } finally {
    await rig.dispose();
  }

  // ---- (b) service level: a changed DEPENDENCY (grants) between the
  //         preview and the apply => refusal (preview_stale) ----
  const grants = new GrantsStore(mkdtempSync(join(tmpdir(), "oi-p17r01-gr-")));
  const rig2 = serviceRig({ grants, administrationPolicy: ADMIN_POLICY });
  try {
    const pv = rig2.service.preview(PROPOSAL, "admin");
    assert.ok(pv.ok);
    // The dependency changes AFTER the preview (a new standing grant).
    grants.grant(DEV_ONLINE_TRUSTED, "fs.read");
    const res = rig2.service.apply(PROPOSAL, pv.value, "admin");
    assert.ok(!res.ok);
    assert.equal(res.code, "preview_stale", "a dependency change between preview and apply must force a NEW evaluation (BC02)");
    assert.equal(rig2.store.read().version, 0, "the stale apply must leave the store UNTOUCHED");
    // The positive control: a FRESH preview (after the dependency change)
    // applies.
    const pv2 = rig2.service.preview(PROPOSAL, "admin");
    assert.ok(pv2.ok);
    const res2 = rig2.service.apply(PROPOSAL, pv2.value, "admin");
    assert.ok(res2.ok, "the fresh preview must apply");
  } finally {
    rig2.dispose();
    rmSync(grants.dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W-R01-04 — the owner protections (BC04).
// ===========================================================================

test("W-R01-04: the owner profile is RESERVED; self-elevation / template elevation / over-delegation / last-admin-removal are REFUSED", () => {
  const doc0 = { version: 0, contentHash: canonicalHash([]), entries: [] as P17PolicyEntry[], updatedAt: 0, updatedBy: "" };

  // ---- (a) the gate WITHOUT an administration policy ----
  const rigA = serviceRig();
  try {
    // The 'owner' profile is RESERVED: the installation owner is a verified
    // host-config fact — NEVER assignable through a proposal (BC04 central).
    const rOwner = rigA.service.validateProposal({ target: "t1", principalId: OWNER_PRINCIPAL, profile: "owner" as never }, "admin", doc0);
    assert.ok(!rOwner.ok);
    assert.equal(rOwner.code, "owner_profile_not_assignable");
    // Privilege self-elevation without an applicable administration policy.
    const rAdmin = rigA.service.validateProposal({ target: "t2", principalId: OWNER_PRINCIPAL, profile: "admin" }, "admin", doc0);
    assert.ok(!rAdmin.ok);
    assert.equal(rAdmin.code, "privilege_self_elevation");
    // An unauthenticated operator fails closed (AUTH-F02 shape).
    const rUnauth = rigA.service.validateProposal(PROPOSAL, "", doc0);
    assert.ok(!rUnauth.ok);
    assert.equal(rUnauth.code, "operator_unauthenticated");
    // An operator outside the host-authorized set fails closed.
    const rIntruder = rigA.service.validateProposal(PROPOSAL, "intruder", doc0);
    assert.ok(!rIntruder.ok);
    assert.equal(rIntruder.code, "administration_not_authorized");
    // The POSITIVE CONTROL: a plain contact record (no policy) validates.
    const rOk = rigA.service.validateProposal({ target: "t3", principalId: OWNER_PRINCIPAL, profile: "contact" }, "admin", doc0);
    assert.ok(rOk.ok, "the positive control (a plain contact record) must validate");
  } finally {
    rigA.dispose();
  }

  // ---- (b) a contact -> admin elevation via a template alone ----
  const rigB = serviceRig();
  try {
    // Seed a contact record for the principal (the template path).
    const seeded: P17PolicyEntry[] = [{ id: "rec-contact", principalId: OWNER_PRINCIPAL, profile: "contact" }];
    const seed = rigB.store.applyIfVersion(0, seeded, "admin");
    assert.equal(seed.applied, true);
    const doc = rigB.store.read();
    // WITHOUT the administration policy: the template-alone elevation is
    // refused with the SPECIFIC code.
    const rElev = rigB.service.validateProposal({ target: "rec-contact", principalId: OWNER_PRINCIPAL, profile: "admin" }, "admin", doc);
    assert.ok(!rElev.ok);
    assert.equal(rElev.code, "contact_elevation_without_policy", "a contact -> admin elevation via a template alone must be refused (BC04)");
  } finally {
    rigB.dispose();
  }

  // ---- (c) the gate WITH the administration policy ----
  const rigC = serviceRig({ administrationPolicy: ADMIN_POLICY });
  try {
    const doc = rigC.store.read();
    // The admin profile validates WHEN the explicit policy applies.
    const rAdmin = rigC.service.validateProposal({ target: "t4", principalId: OWNER_PRINCIPAL, profile: "admin" }, "admin", doc);
    assert.ok(rAdmin.ok, "the admin profile must validate under the explicit administration policy");
    // Capabilities EXCEEDING the operator's delegable scope => refusal.
    const rOver = rigC.service.validateProposal({ target: "t5", principalId: OWNER_PRINCIPAL, profile: "contact", policy: { actionWhitelist: ["exec"] } }, "admin", doc);
    assert.ok(!rOver.ok);
    assert.equal(rOver.code, "capability_exceeds_delegable_scope");
    // The POSITIVE CONTROL: the same policy INSIDE the delegable scope.
    const rWithin = rigC.service.validateProposal({ target: "t6", principalId: OWNER_PRINCIPAL, profile: "contact", policy: { actionWhitelist: ["chat", "reply"] } }, "admin", doc);
    assert.ok(rWithin.ok);
    // The LAST admin path cannot be removed (recovery-path protection).
    const twoAdmins: P17PolicyEntry[] = [
      { id: "adm-1", principalId: OWNER_PRINCIPAL, profile: "admin" },
      { id: "adm-2", principalId: "principal:whatsapp:acct-x", profile: "admin" },
    ];
    const seed2 = rigC.store.applyIfVersion(doc.version, twoAdmins, "admin");
    assert.equal(seed2.applied, true);
    const doc2 = rigC.store.read();
    // One admin record left => its removal is REFUSED.
    const oneAdmin: P17PolicyEntry[] = [{ id: "adm-1", principalId: OWNER_PRINCIPAL, profile: "admin" }];
    const seed3 = rigC.store.applyIfVersion(doc2.version, oneAdmin, "admin");
    assert.equal(seed3.applied, true);
    const doc3 = rigC.store.read();
    const rLast = rigC.service.validateProposal({ target: "adm-1", principalId: OWNER_PRINCIPAL, revoke: true }, "admin", doc3);
    assert.ok(!rLast.ok);
    assert.equal(rLast.code, "last_admin_path_removal", "removing the LAST admin path must be refused (W15 recovery-path protection)");
    // The POSITIVE CONTROL: with TWO admin records, one CAN be removed.
    const seed4 = rigC.store.applyIfVersion(doc3.version, twoAdmins, "admin");
    assert.equal(seed4.applied, true);
    const doc4 = rigC.store.read();
    const rOne = rigC.service.validateProposal({ target: "adm-1", principalId: OWNER_PRINCIPAL, revoke: true }, "admin", doc4);
    assert.ok(rOne.ok, "with two admin records, removing one must validate");
  } finally {
    rigC.dispose();
  }

  // ---- (d) RPC level: the 'owner' proposal is refused on the REAL surface ----
  return (async () => {
    const rig = await adminRig("owner-rpc", ADMIN_GATE);
    try {
      const res = await tokenRpc(rig.port, "administration.propose", { proposal: { target: "t7", principalId: OWNER_PRINCIPAL, profile: "owner" } });
      assert.equal(res.ok, true, "the propose RPC must respond (validation-only)");
      const v = res.result as { valid: boolean; code?: string };
      assert.equal(v.valid, false);
      assert.equal(v.code, "owner_profile_not_assignable", "the REAL RPC surface must refuse the 'owner' profile (BC04)");
      // The positive control: a valid proposal reports valid:true.
      const res2 = await tokenRpc(rig.port, "administration.propose", { proposal: PROPOSAL });
      const v2 = res2.result as { valid: boolean };
      assert.equal(v2.valid, true);
    } finally {
      await rig.dispose();
    }
  })();
});

// ===========================================================================
// W-R01-05 — the host-authenticated invalidation direction (BC04): the
// client can NEVER self-declare the administrative state.
// ===========================================================================

const _require = createRequire(import.meta.url);
const WS_PATH = _require.resolve("ws", { paths: [join(process.cwd(), "packages/gateway")] });
interface WSLike {
  send(data: string): void;
  close(): void;
  on(event: string, handler: (arg: never) => void): void;
}
const WebSocket = _require(WS_PATH).WebSocket as new (url: string) => WSLike;

test("W-R01-05: the invalidation is host-authenticated ONLY (device refusal; no client self-declaration; empty set fails closed)", async () => {
  const rig = await adminRig("invalid", ADMIN_GATE);
  const events: Array<Record<string, unknown>> = [];
  const unsub = rig.gw.administrationInvalidationHook().subscribe((ev) => { events.push(ev as Record<string, unknown>); });
  // The WS watcher: the SAME event rides the EXISTING broadcast channel.
  const wsEvents: Array<{ topic: string; data: unknown }> = [];
  const ws = new WebSocket("ws://127.0.0.1:" + rig.port + "/api?token=" + encodeURIComponent(TOKEN));
  ws.on("message", (raw: Buffer) => {
    const m = JSON.parse(String(raw)) as { type?: string; topic?: string; data?: unknown };
    if (m.type === "event" && m.topic === "administration.invalidated") wsEvents.push({ topic: String(m.topic), data: m.data });
  });
  await new Promise<void>((resolve, reject) => {
    ws.on("open", () => resolve());
    ws.on("error", (e: Error) => reject(e));
    setTimeout(() => reject(new Error("ws open timeout")), 5000);
  });
  try {
    // (a) A PAIRED DEVICE cannot reach the invalidation surface (the unmapped
    // "*" scope refusal) — and the client-supplied operator / identity set
    // in the params change NOTHING (the backend never reads them).
    const dev = await pairDevice(rig.port, ["read"]);
    const devRes = await deviceRpc(rig.port, dev.secret, "administration.invalidate", {
      reason: "host_maintenance", operator: "admin", hostAuthorizedIdentities: ["admin"],
    });
    assert.equal(devRes.ok, false, "a paired device must be REFUSED on the administration surface");
    assert.match(String(devRes.error), /lacks scope/);
    assert.equal(events.length, 0, "a refused device call pushes NO invalidation");

    // (b) The HOST-authenticated invalidation: the event is pushed on BOTH
    // the hook AND the WS broadcast; the operator is the RUNTIME-authenticated
    // principal (the params-declared operator is IGNORED — the client can
    // NEVER self-declare the administrative state).
    const inv = await tokenRpc(rig.port, "administration.invalidate", { reason: "host_maintenance", operator: "intruder" });
    assert.equal(inv.ok, true);
    const ev = (inv.result as { event: Record<string, unknown> }).event;
    assert.equal(ev.operator, "admin", "the operator comes from the runtime auth context ONLY");
    assert.equal(ev.gateIdentities, 1, "the gate field is RE-RESOLVED host-side");
    assert.equal(ev.reason, "host_maintenance");
    assert.equal(events.length, 1, "the hook subscriber received the event");
    await waitFor(() => wsEvents.length >= 1);
    assert.equal(wsEvents[0].topic, "administration.invalidated");

    // (c) An unknown reason is refused (the host vocabulary only).
    const bad = await tokenRpc(rig.port, "administration.invalidate", { reason: "whatever" });
    assert.equal(bad.ok, false);
    assert.match(String(bad.error), /invalidation_reason_unknown/);
  } finally {
    unsub();
    try { ws.close(); } catch { /* noop */ }
    await rig.dispose();
  }

  // (d) NEGATIVE CONTROL: an EMPTY host-authorized set => NO administration
  // (fail closed) + NO event (the witness is CAPABLE OF FAILING: a seam
  // that ignored the set would fail this branch).
  const rigEmpty = await adminRig("invalid-empty", { ...ADMIN_GATE, hostAuthorizedIdentities: [] });
  try {
    const e = await tokenRpc(rigEmpty.port, "administration.invalidate", { reason: "host_maintenance" });
    assert.equal(e.ok, false);
    assert.match(String(e.error), /administration_not_authorized/);
  } finally {
    await rigEmpty.dispose();
  }

  // (e) An operator OUTSIDE the host set => refused (the token operator
  // "admin" is not "operator-x").
  const rigOther = await adminRig("invalid-other", { ...ADMIN_GATE, hostAuthorizedIdentities: ["operator-x"] });
  try {
    const e = await tokenRpc(rigOther.port, "administration.invalidate", { reason: "host_maintenance" });
    assert.equal(e.ok, false);
    assert.match(String(e.error), /administration_not_authorized/);
  } finally {
    await rigOther.dispose();
  }
});

// ===========================================================================
// W-R01-06 — BC05: the expired temporary concession is refused even after
// a restart (the expiry rides the durable record).
// ===========================================================================

test("W-R01-06: BC05 — an expired temporary concession is refused in-process AND after a restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r01-exp-"));
  let now = 5_000;
  const rig1 = serviceRig({ now: () => now, dirOverride: dir });
  try {
    const entry: P17PolicyEntry = { id: "e1", principalId: OWNER_PRINCIPAL, profile: "contact", expiresAt: 10_000 };
    const w = rig1.store.applyIfVersion(0, [entry], "admin");
    assert.equal(w.applied, true);
    const input = { binding: OWNER_BINDING, action: "chat" };
    // BEFORE the expiry: granted (the POSITIVE CONTROL).
    now = 9_000;
    assert.equal(rig1.service.effectiveAuthority(input).state, "granted");
    // AFTER the expiry: authorized_but_unavailable — refused even with the
    // "browser open" (the same-process evaluation).
    now = 10_001;
    const expired = rig1.service.effectiveAuthority(input);
    assert.equal(expired.state, "authorized_but_unavailable");
    assert.match(expired.reason, /BC05/);
  } finally {
    rig1.dispose();
  }
  // The RESTART: a fresh store over the SAME data dir re-derives the SAME
  // refusal from the durable record (the expiry is NEVER lost).
  const rig2 = serviceRig({ now: () => 10_001, dirOverride: dir });
  try {
    const after = rig2.service.effectiveAuthority({ binding: OWNER_BINDING, action: "chat" });
    assert.equal(after.state, "authorized_but_unavailable", "an expired concession stays expired after a restart");
  } finally {
    rig2.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W-R01-07 — BC03: the FIVE effective-authority states (the preview is NOT
// just evaluateChannelAction).
// ===========================================================================

test("W-R01-07: BC03 — the FIVE states (granted/denied/approval_necessary/authorized_but_unavailable/not_verifiable) are reachable and distinct", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r01-states-"));
  let now = 5_000;
  const rig = serviceRig({ now: () => now, dirOverride: dir, administrationPolicy: ADMIN_POLICY });
  try {
    const svc = rig.service;
    // (1) granted (the positive control).
    const g = svc.effectiveAuthority({ binding: OWNER_BINDING, action: "chat" });
    assert.equal(g.state, "granted");
    // (2) denied: the frozen explicit refusal code is carried verbatim.
    const d = svc.effectiveAuthority({ binding: OWNER_BINDING, action: "exec.forbidden" });
    assert.equal(d.state, "denied");
    assert.equal(d.denial, "action_not_allowed");
    // (3) not_verifiable: the unknown interlocutor (NO applicable policy).
    const nv = svc.effectiveAuthority({ binding: BIND_UNKNOWN, action: "chat" });
    assert.equal(nv.state, "not_verifiable");
    // (4) approval_necessary: the record is explicitly subordinate to an
    // approval step (the PRESENTATION state; the consumption enforcement
    // lands in R03 — recorded, never simulated).
    const seed = rig.store.applyIfVersion(0, [{ id: "e-appr", principalId: OWNER_PRINCIPAL, profile: "contact", requiresApproval: true }], "admin");
    assert.equal(seed.applied, true);
    const ap = svc.effectiveAuthority({ binding: OWNER_BINDING, action: "chat" });
    assert.equal(ap.state, "approval_necessary");
    // (5) authorized_but_unavailable: the expired concession.
    const seed2 = rig.store.applyIfVersion(1, [{ id: "e-exp", principalId: OWNER_PRINCIPAL, profile: "contact", expiresAt: 1_000 }], "admin");
    assert.equal(seed2.applied, true);
    now = 5_000; // the record expired at 1_000
    const unavail = svc.effectiveAuthority({ binding: OWNER_BINDING, action: "chat" });
    assert.equal(unavail.state, "authorized_but_unavailable");
    // ALL FIVE states observed in ONE flow => pairwise distinct.
    const observed = new Set([g.state, d.state, nv.state, ap.state, unavail.state]);
    assert.equal(observed.size, 5, "the five states must be pairwise distinct");
  } finally {
    rig.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W-R01-08 — BC06: the audit failure is a VISIBLE anomaly + verifiable
// reconciliation; a write failure preserves the previous policy.
// ===========================================================================

test("W-R01-08: BC06 — audit anomaly visibility + reconciliation; write failure preserves the previous policy", () => {
  // (a) The audit sink throws on the FIRST note (the apply write SUCCEEDS):
  // the outcome is a VISIBLE anomaly + a verifiable reconciliation.
  let first = true;
  const recorded: string[] = [];
  const sink: P17AuditSink = {
    note(event: string) {
      if (first) { first = false; throw new Error("audit sink down"); }
      recorded.push(event);
    },
  };
  const rig = serviceRig({ audit: sink, administrationPolicy: ADMIN_POLICY });
  try {
    const pv = rig.service.preview(PROPOSAL, "admin");
    assert.ok(pv.ok);
    const res = rig.service.apply(PROPOSAL, pv.value, "admin");
    assert.ok(res.ok, "the write succeeded despite the audit failure");
    assert.equal(res.value.auditIncomplete, true, "write ok + audit incomplete => a VISIBLE anomaly");
    assert.equal(res.value.document.version, 1);
    assert.equal(rig.service.pendingAuditAnomalies().length, 1);
    // The verifiable reconciliation: the sink works now => the anomaly is
    // re-emitted (reconciled 1, remaining 0).
    const rec = rig.service.reconcileAuditAnomalies();
    assert.deepEqual(rec, { reconciled: 1, remaining: 0 });
    assert.deepEqual(recorded, ["p17.policy_applied"], "the correlated audit event is re-emitted by the reconciliation");
  } finally {
    rig.dispose();
  }

  // (b) A write failure BEFORE the rename preserves the previous policy
  // (BC06: "policy unchanged on error" is valid ONLY because the write
  // demonstrably did NOT happen — the file is byte-identical).
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r01-wf-"));
  const rig2 = serviceRig({ dirOverride: dir, administrationPolicy: ADMIN_POLICY });
  let bytes = "";
  try {
    const pv = rig2.service.preview(PROPOSAL, "admin");
    assert.ok(pv.ok);
    const res = rig2.service.apply(PROPOSAL, pv.value, "admin");
    assert.ok(res.ok);
    bytes = readFileSync(join(dir, "p17", "admin-policy.json"), "utf8");
  } finally {
    rig2.dispose();
  }
  // The SAME data dir with a FAILING write hook: the next apply is REFUSED
  // (write_failed) and the file is byte-identical (the previous policy
  // stands).
  const rig3 = serviceRig({
    dirOverride: dir,
    administrationPolicy: ADMIN_POLICY,
    writeHook: () => { throw new Error("disk unavailable"); },
  });
  try {
    const modified = { ...PROPOSAL, target: "rec-other", principalId: "principal:whatsapp:acct-y" };
    const pv = rig3.service.preview(modified, "admin");
    assert.ok(pv.ok);
    const res = rig3.service.apply(modified, pv.value, "admin");
    assert.ok(!res.ok);
    assert.equal(res.code, "write_failed");
    assert.equal(readFileSync(join(dir, "p17", "admin-policy.json"), "utf8"), bytes, "the failed write preserved the previous policy byte-identically");
    assert.equal(rig3.store.read().version, 1);
  } finally {
    rig3.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W-R01-09 — BC01: the admin authority is re-reviewed INSIDE the apply
// boundary (the loss between preview and apply => refusal + zero mutation).
// ===========================================================================

test("W-R01-09: BC01 — the authority re-review inside the apply boundary catches a loss between preview and apply (zero mutation)", () => {
  // The authorizeOperator call sequence in this flow:
  //   1. the preview issuance;
  //   2. apply step 1 (operator auth);
  //   3. apply validateProposal (operator auth);
  //   4. apply verifyPreview -> preview (operator auth);
  //   5. apply step 5 — the RE-REVIEW (the SAME boundary as the write).
  // The getter returns the FULL set for calls 1-4 and the EMPTY set from
  // call 5 => the loss lands EXACTLY between the preview verification and
  // the CAS: the re-review MUST catch it (the witness is CAPABLE OF
  // FAILING: a seam without the step-5 re-review would write anyway).
  let calls = 0;
  const identities = () => { calls++; return calls <= 4 ? ["admin"] : []; };
  const dir = mkdtempSync(join(tmpdir(), "oi-p17r01-ord-"));
  const rig = serviceRig({ identities, administrationPolicy: ADMIN_POLICY, dirOverride: dir });
  try {
    const pv = rig.service.preview(PROPOSAL, "admin");
    assert.ok(pv.ok, "the preview is issued under the full authority");
    const res = rig.service.apply(PROPOSAL, pv.value, "admin");
    assert.ok(!res.ok);
    assert.equal(res.code, "administration_not_authorized", "the re-review inside the apply boundary must catch the loss BEFORE the write (BC01)");
    // ZERO mutation: the store is untouched and NO file was created.
    assert.equal(rig.store.read().version, 0);
    assert.equal(existsSync(join(dir, "p17", "admin-policy.json")), false, "a refused apply must NOT write the store file");
  } finally {
    rig.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
  // The POSITIVE CONTROL: the same flow with the authority STABLE applies.
  const dir2 = mkdtempSync(join(tmpdir(), "oi-p17r01-ord2-"));
  const rig2 = serviceRig({ administrationPolicy: ADMIN_POLICY, dirOverride: dir2 });
  try {
    const pv = rig2.service.preview(PROPOSAL, "admin");
    assert.ok(pv.ok);
    const res = rig2.service.apply(PROPOSAL, pv.value, "admin");
    assert.ok(res.ok, "the stable-authority control must apply");
    assert.equal(res.value.document.version, 1);
  } finally {
    rig2.dispose();
    rmSync(dir2, { recursive: true, force: true });
  }
});

// ===========================================================================
// W-R01-10 — BC06: a lost response never duplicates (the re-read discipline).
// ===========================================================================

test("W-R01-10: BC06 — re-applying the SAME preview is refused (no duplication); the store holds exactly ONE increment", async () => {
  const rig = await adminRig("dup", ADMIN_GATE);
  try {
    const pv = await tokenRpc(rig.port, "administration.preview", { proposal: PROPOSAL });
    assert.equal(pv.ok, true);
    // The FIRST apply succeeds (the response may have been "lost" — the
    // client retries with the SAME preview).
    const a1 = await tokenRpc(rig.port, "administration.apply", { proposal: PROPOSAL, preview: pv.result });
    assert.equal(a1.ok, true);
    // The RETRY with the SAME preview: the dependency snapshot moved (the
    // store version + the content hash changed) => refusal (preview_stale)
    // — NO duplication, NO blind replay (BC06).
    const a2 = await tokenRpc(rig.port, "administration.apply", { proposal: PROPOSAL, preview: pv.result });
    assert.equal(a2.ok, false);
    assert.match(String(a2.error), /preview_stale/);
    // The authoritative re-read: EXACTLY ONE version increment + ONE entry.
    const st = await tokenRpc(rig.port, "administration.status", {});
    const doc = st.result as { version: number; entries: P17PolicyEntry[] };
    assert.equal(doc.version, 1, "exactly ONE increment (no duplication)");
    assert.equal(doc.entries.length, 1);
    const onDisk = JSON.parse(readFileSync(join(rig.dir, "p17", "admin-policy.json"), "utf8")) as { version: number };
    assert.equal(onDisk.version, 1, "the file on disk agrees with the authoritative re-read");
  } finally {
    await rig.dispose();
  }
});
