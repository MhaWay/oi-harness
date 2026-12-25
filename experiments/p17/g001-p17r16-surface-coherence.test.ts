/**
 * G001-P17-R16 (P17-BC16, P1 — tranche 16) — W25: SURFACE COHERENCE.
 * After the revocation of an operator, EVERY surface is verified
 * SEPARATELY: `administration.status`, `administration.effective`,
 * `administration.preview`, `administration.apply`, `administration.revoke`,
 * `administration.revokeOperator`, `dashboard.matrix`, the already-open
 * WebUI, reconnection and restart. EACH surface respects the CURRENT
 * authority + its OWN explicitly-foreseen visibility perimeter. Loss of
 * admin authority NEVER leaves a privileged projection accessible via a
 * previous path.
 *
 * THE W25 WITNESS (the P17-BC16 directive — every surface is reached at the
 * ACTUAL enforcement boundary with a DIRECTLY-OBSERVED outcome; NEVER a
 * vacuous assertion, NEVER a textual reply as proof):
 *   W25-1  revokeOperator(B, A) succeeds; B loses access IMMEDIATELY;
 *   W25-2  EACH surface SEPARATELY refuses the revoked B:
 *            authorizeOperator(B)            -> administration_not_authorized;
 *            consultEffectiveAuthority(B,..) -> administration_not_authorized
 *                                              (the authority step 1 lands FIRST);
 *            preview(PROPOSAL, B)            -> administration_not_authorized;
 *            apply(PROPOSAL, betaPreview, B) -> administration_not_authorized
 *                                              (ZERO store-version movement);
 *            revoke(target, betaPreview, B)  -> administration_not_authorized;
 *            revokeOperator(target, B)       -> administration_not_authorized
 *                                              (the revoker MUST be CURRENTLY
 *                                               authorized);
 *   W25-3  the dashboard.matrix projection is HOST-SIDE + ADMIN-ONLY: an
 *          authenticated host operator reaches it; a paired device caller is
 *          REFUSED (the "*" fail-closed perimeter — the privileged projection
 *          is NEVER exposed to an unauthorized principal);
 *   W25-4  restart the SAME dataDir (a FRESH store + service): B REMAINS
 *          revoked (the durable revocation survives); the marker SURVIVES;
 *   W25-5  reconnection (a FRESH authorizeOperator for B): NO admin authority;
 *   W25-6  A's operation still ALLOWED (the recovery path stands);
 *   W25-7  last-admin protection: revokeOperator(A, A) ->
 *          last_admin_operator_removal (A RETAINS the access);
 *   W25-8  explicit authorized restoration of B -> access available again;
 *          the marker is REMOVED.
 *
 * POSITIVE CONTROLS (before the revocation B can access EVERY surface:
 * authorizeOperator / consultEffectiveAuthority / preview / apply; and A can
 * revokeOperator). NEGATIVE CONTROLS (after the revocation NONE of them is
 * reachable by B). MUTATION CHECK (W25-MUT): disabling the durable reload =>
 * the restart RE-ENABLES B => the durability witness FAILS; reverting => it
 * passes — the durable reload is the LOAD-BEARING component (the witness is
 * NEVER vacuous).
 *
 * THE SEAM PATTERN: the durable revocation is the R15 SERVICE-level opt-in
 * seam `durableOperatorRevocation` (rides the R10 `dynamicOperatorRevocation`
 * seam; STRICTLY true on BOTH). ABSENT => the production byte-identical
 * baseline; PRESENT => additive, reversible, fail-closed. The LAST-ADMIN
 * protection is PRESERVED. NO second IAM / NO parallel registry / NO new
 * effect kernel: the EXISTING P17AdminPolicyStore CAS + the
 * P17AdministrationService + the GrantsStore are REUSED. NO production source
 * change in this tranche (the durable seam ALREADY exists from R15 — W25 is a
 * VERIFICATION witness; the diff is the new test file + the manifest entry).
 *
 * HONEST LIMITS (documented precisely, never simulated):
 *   - the durable seam is a SERVICE-level opt-in: the production gateway
 *     config surface does NOT pass `durableOperatorRevocation` (the gateway
 *     wiring is the P18 adoption step) — so through the PRODUCTION gateway RPC
 *     a restart still re-enables a revoked operator. This W25 verification is
 *     therefore performed at the AUTHORITATIVE service/primitive level (like
 *     R15); the gateway rows prove the gate-ABSENT baseline (NO p17 file) +
 *     the gate-PRESENT RPC surface + the dashboard.matrix perimeter, and the
 *     durable-seam restart verification is at the service level;
 *   - a restart is an IN-PROCESS reconstruction (a FRESH P17AdminPolicyStore
 *     load + a FRESH P17AdministrationService over the SAME dataDir — the
 *     EXACT reconstruction a gateway restart performs), NOT a full process
 *     kill (that is the R12 SIGKILL subject);
 *   - the already-open WebUI surface: the server-side signal is the
 *     operator_privilege_loss invalidation pushed through the EXISTING
 *     host-authenticated direction (the R04 WebUI epoch guard consumes it and
 *     REMOVES the privileged data — a late response NEVER re-populates the
 *     screen); the client-side epoch-guard consumption is the R04 subject.
 *
 * OFFLINE: loopback only; synthetic identities; NO Spark inference; NO real
 * communication. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrantsStore } from "../../packages/core/src/index.ts";
import {
  P17AdministrationService,
  P17_REVOCATION_ID_PREFIX,
  P17_REVOCATION_NOTE,
  isP17RevocationMarker,
} from "../../packages/gateway/src/p17-administration.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyDocument } from "../../packages/gateway/src/p17-admin-store.ts";
import type { ChannelPolicy, ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import {
  TOKEN, tokenRpc, deviceRpc, pairDevice, controlledGatewayProvider, seedGatewayFiles,
} from "../p16e/p16e-fixtures.ts";

// ===========================================================================
// The synthetic identities (OFFLINE — synthetic ONLY; NO real credentials).
// ===========================================================================

/** A = the revoking operator; B = the revoked operator. */
const ALPHA = "admin-alpha";
const BETA = "admin-beta";
const IDENTITIES: readonly string[] = [ALPHA, BETA];

/** The explicit host administration policy (the BC04 delegable ceiling). */
const ADMIN_POLICY: ChannelPolicy = {
  actionWhitelist: ["administration", "chat"],
  privilegedActions: ["administration"],
};

/** A well-formed proposal (the unit of B's "previous preview" + the record
 *  the revoked B attempts to revoke). */
const PROPOSAL = {
  target: "rec-witness",
  principalId: "principal:whatsapp:acct-witness:sender:snd-witness",
  profile: "contact" as const,
  policy: { actionWhitelist: ["chat"], authorizedRecipients: ["conv-witness"] },
};

/** A HOST-VERIFIED binding (the interlocutor perimeter for the
 *  consultEffectiveAuthority surface — resolveHostVerifiedBinding only
 *  resolves a binding that is part of the host-verified set). */
const BINDING: ChannelBinding = {
  channel: "whatsapp", account: "acct-witness", sender: "sender-witness",
  conversation: "conv-witness", isGroup: false,
};

// ===========================================================================
// The rig: the REAL P17AdministrationService over the REAL
// P17AdminPolicyStore + the REAL GrantsStore on a REAL temp dataDir.
// ===========================================================================

type Rig = {
  service: P17AdministrationService;
  store: P17AdminPolicyStore;
  auditEvents: Array<{ event: string; meta?: Record<string, unknown> }>;
  invalidationEvents: Array<Record<string, unknown>>;
};

function buildRig(
  dataDir: string,
  identities: readonly string[],
  opts: { dynamic?: boolean; durable?: boolean; bindings?: readonly ChannelBinding[] } = {},
): Rig {
  const store = new P17AdminPolicyStore({ dataDir });
  const auditEvents: Array<{ event: string; meta?: Record<string, unknown> }> = [];
  const invalidationEvents: Array<Record<string, unknown>> = [];
  const grants = new GrantsStore(dataDir);
  // A live tool grant (the AUTH-06 source the projection + the service reuse).
  grants.grant("local", "write_file");
  const service = new P17AdministrationService({
    store,
    hostAuthorizedIdentities: () => [...identities],
    administrationPolicy: ADMIN_POLICY,
    grants,
    devices: { all: () => [] },
    ...(opts.bindings ? { bindings: opts.bindings } : {}),
    audit: { note: (event, meta) => { auditEvents.push({ event, meta }); } },
    pushInvalidation: (ev) => { invalidationEvents.push(ev as Record<string, unknown>); },
    ...(opts.dynamic !== undefined ? { dynamicOperatorRevocation: opts.dynamic } : {}),
    ...(opts.durable !== undefined ? { durableOperatorRevocation: opts.durable } : {}),
  });
  return { service, store, auditEvents, invalidationEvents };
}

/** Read the authoritative document from DISK (the enforcement boundary). */
function readDoc(dataDir: string): P17PolicyDocument {
  return JSON.parse(readFileSync(join(dataDir, "p17", "admin-policy.json"), "utf8")) as P17PolicyDocument;
}

/** Unwrap a Result (throw on refusal — the test fails with the reason). */
function unwrap<T>(r: { ok: true; value: T } | { ok: false; code: string; reason: string }, msg: string): T {
  if (!r.ok) throw new Error(msg + " — REFUSED with " + r.code + ": " + r.reason);
  return r.value;
}

/** The refusal code of a Result (or "" when ok). */
function codeOf(r: { ok: boolean; code?: string }): string {
  return r.ok ? "" : String(r.code ?? "");
}

// ===========================================================================
// W25 — SURFACE COHERENCE: after the revocation of an operator, EACH
// surface is verified SEPARATELY at the ACTUAL enforcement boundary.
// ===========================================================================

test("W25: SURFACE COHERENCE — revokeOperator(B,A) (B loses access IMMEDIATELY) -> EACH surface SEPARATELY refuses the revoked B (authorizeOperator / consultEffectiveAuthority / preview / apply / revoke / revokeOperator) -> dashboard.matrix is host-side + admin-only -> restart the SAME dataDir (B REMAINS revoked) -> reconnection (NO admin authority) -> A's operation ALLOWED -> remove the LAST admin REFUSED -> explicit authorized restoration of B (access available again)", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p17r16-w25-"));
  try {
    // ---- POSITIVE CONTROLS (BEFORE the revocation B can access EVERY
    //      surface + A can revoke). The rig carries the host-verified binding
    //      so consultEffectiveAuthority can resolve it.
    const rig1 = buildRig(dataDir, IDENTITIES, { dynamic: true, durable: true, bindings: [BINDING] });
    assert.ok(rig1.service.authorizeOperator(ALPHA).ok, "W25 positive control: A is operational");
    assert.ok(rig1.service.authorizeOperator(BETA).ok, "W25 positive control: B is operational (the administration surface authorizes B)");
    // B can CONSULT the effective authority (the authority step 1 passes).
    const consultBBefore = rig1.service.consultEffectiveAuthority(BETA, BINDING, "administration");
    assert.ok(consultBBefore.ok, "W25 positive control: B can consultEffectiveAuthority BEFORE the revocation: " + (consultBBefore.ok ? "" : consultBBefore.reason));
    // B can PREVIEW (the "previous preview" issued WHILE B is operational).
    const pvBeta = rig1.service.preview(PROPOSAL, BETA);
    assert.ok(pvBeta.ok, "W25 positive control: B's preview is issued WHILE B is operational: " + (pvBeta.ok ? "" : pvBeta.reason));
    const betaPreview = unwrap(pvBeta, "W25 positive control: B's preview");
    // B can APPLY (the apply surface works BEFORE the revocation — and this
    // lands the "rec-witness" record the revoked B later attempts to revoke).
    const pvBApply = unwrap(rig1.service.preview(PROPOSAL, BETA), "W25 positive control: B's apply preview");
    const apB = rig1.service.apply(PROPOSAL, pvBApply, BETA);
    assert.ok(apB.ok, "W25 positive control: B can apply BEFORE the revocation (the record lands): " + (apB.ok ? "" : apB.reason));
    const docAfterSeed = readDoc(dataDir);
    assert.ok(docAfterSeed.entries.some((e) => e.id === "rec-witness"), "W25 positive control: B's apply landed the rec-witness record (the revoke-surface target exists)");

    // ---- W25-1: revokeOperator(B, A) succeeds; B loses access IMMEDIATELY.
    const rev = rig1.service.revokeOperator(BETA, ALPHA);
    assert.ok(rev.ok, "W25-1: A revokes B through the AUTHORITATIVE mechanism: " + (rev.ok ? "" : rev.reason));
    // B loses access IMMEDIATELY (the SAME process — NO restart needed).
    const authBAfterRev = rig1.service.authorizeOperator(BETA);
    assert.ok(!authBAfterRev.ok, "W25-1: B loses access IMMEDIATELY after the revocation (NO restart necessary)");
    assert.equal(codeOf(authBAfterRev), "administration_not_authorized", "W25-1: the refusal carries the EXPLICIT administration_not_authorized code");
    // The revocation audits + invalidates through the EXISTING direction (the
    // operator_privilege_loss signal the already-open WebUI epoch guard consumes).
    assert.ok(rig1.auditEvents.some((a) => a.event === "p17.operator_revoked"), "W25-1: the revocation audits through the EXISTING sink");
    assert.ok(rig1.invalidationEvents.some((e) => e.reason === "operator_privilege_loss"), "W25-1: the revocation pushes the operator_privilege_loss invalidation (the already-open WebUI epoch-guard signal)");
    // THE DURABILITY EVIDENCE: the revocation decision is persisted as a
    // RESERVED marker record inside the authoritative document (the EXISTING
    // CAS — NO second IAM, NO parallel registry).
    const docAfterRev = readDoc(dataDir);
    const markers = docAfterRev.entries.filter(isP17RevocationMarker);
    assert.equal(markers.length, 1, "W25-1: the revocation decision is persisted as EXACTLY ONE reserved marker record");
    assert.equal(markers[0].principalId, BETA, "W25-1: the marker binds the revoked identity");
    assert.ok(markers[0].id.startsWith(P17_REVOCATION_ID_PREFIX), "W25-1: the marker carries the reserved id prefix");
    assert.equal(markers[0].note, P17_REVOCATION_NOTE, "W25-1: the marker carries the reserved note");

    // ---- W25-2: EACH surface SEPARATELY refuses the revoked B. The store
    //      version is captured BEFORE the per-surface block so the refused
    //      apply/revoke cause ZERO store-version movement.
    const versionBeforeSurfaces = readDoc(dataDir).version;

    // (1) administration.status-equivalent: authorizeOperator (the status
    //     surface authorizes via authorizeOperator — gateway.ts administration.status).
    const s1 = rig1.service.authorizeOperator(BETA);
    assert.ok(!s1.ok, "W25-2 surface[administration.status]: authorizeOperator(B) REFUSES the revoked operator");
    assert.equal(codeOf(s1), "administration_not_authorized", "W25-2 surface[administration.status]: the refusal is administration_not_authorized");

    // (2) administration.effective: consultEffectiveAuthority (the authority
    //     step 1 — authorizeOperator — lands BEFORE any binding information).
    const s2 = rig1.service.consultEffectiveAuthority(BETA, BINDING, "administration");
    assert.ok(!s2.ok, "W25-2 surface[administration.effective]: consultEffectiveAuthority(B) REFUSES the revoked operator");
    assert.equal(codeOf(s2), "administration_not_authorized", "W25-2 surface[administration.effective]: the refusal is the AUTHORITY refusal (step 1)");

    // (3) administration.preview: preview(PROPOSAL, B) REFUSES.
    const s3 = rig1.service.preview(PROPOSAL, BETA);
    assert.ok(!s3.ok, "W25-2 surface[administration.preview]: preview(PROPOSAL, B) REFUSES the revoked operator");
    assert.equal(codeOf(s3), "administration_not_authorized", "W25-2 surface[administration.preview]: the refusal is administration_not_authorized");

    // (4) administration.apply: apply(PROPOSAL, betaPreview, B) REFUSES (the
    //     PRE-revocation preview handle — valid moments before — is refused;
    //     the authority re-review lands FIRST). ZERO store-version movement.
    const s4 = rig1.service.apply(PROPOSAL, betaPreview, BETA);
    assert.ok(!s4.ok, "W25-2 surface[administration.apply]: apply(PROPOSAL, betaPreview, B) REFUSES the revoked operator");
    assert.equal(codeOf(s4), "administration_not_authorized", "W25-2 surface[administration.apply]: the refusal is the AUTHORITY refusal (BC01 step 1)");
    const versionAfterApply = readDoc(dataDir).version;
    assert.equal(versionAfterApply, versionBeforeSurfaces, "W25-2 surface[administration.apply]: the refused confirmation caused ZERO store-version movement");

    // (5) administration.revoke: revoke("rec-witness", betaPreview, B) REFUSES
    //     (the record EXISTS, so the refusal lands at the authority re-review,
    //     NEVER at a missing-target proposal_invalid).
    const s5 = rig1.service.revoke("rec-witness", betaPreview, BETA);
    assert.ok(!s5.ok, "W25-2 surface[administration.revoke]: revoke(rec-witness, betaPreview, B) REFUSES the revoked operator");
    assert.equal(codeOf(s5), "administration_not_authorized", "W25-2 surface[administration.revoke]: the refusal is the AUTHORITY refusal (the revoked operator can NEVER revoke)");
    const versionAfterRevoke = readDoc(dataDir).version;
    assert.equal(versionAfterRevoke, versionBeforeSurfaces, "W25-2 surface[administration.revoke]: the refused revoke caused ZERO store-version movement");

    // (6) administration.revokeOperator: revokeOperator(ALPHA, B) REFUSES (the
    //     REVOKER must be CURRENTLY authorized — B is no longer authorized).
    const s6 = rig1.service.revokeOperator(ALPHA, BETA);
    assert.ok(!s6.ok, "W25-2 surface[administration.revokeOperator]: revokeOperator(ALPHA, B) REFUSES (the revoker B is revoked)");
    assert.equal(codeOf(s6), "administration_not_authorized", "W25-2 surface[administration.revokeOperator]: the refusal is administration_not_authorized (the revoker MUST be currently authorized)");

    // The SIX surfaces ALL refused + ZERO store-version movement across the
    // whole per-surface block (the only durable change is the W25-1 marker).
    const versionAfterSurfaces = readDoc(dataDir).version;
    assert.equal(versionAfterSurfaces, versionBeforeSurfaces, "W25-2: the WHOLE per-surface block caused ZERO store-version movement (the revocation marker is the ONLY durable change)");

    // ---- W25-4: restart the SAME data directory (B REMAINS revoked). The
    //      restart = a FRESH P17AdminPolicyStore load + a FRESH
    //      P17AdministrationService over the SAME dataDir (the EXACT
    //      reconstruction a gateway restart performs).
    const rig2 = buildRig(dataDir, IDENTITIES, { dynamic: true, durable: true, bindings: [BINDING] });
    const authBAfterRestart = rig2.service.authorizeOperator(BETA);
    assert.ok(!authBAfterRestart.ok, "W25-4: B REMAINS revoked after the restart on the SAME dataDir (NO implicit re-enablement)");
    assert.equal(codeOf(authBAfterRestart), "administration_not_authorized", "W25-4: the post-restart refusal carries administration_not_authorized");
    // A REMAINS authorized (the recovery path stands).
    assert.ok(rig2.service.authorizeOperator(ALPHA).ok, "W25-4: A REMAINS authorized after the restart");
    // The durable marker SURVIVES the restart (re-read from disk).
    const docAfterRestart = readDoc(dataDir);
    const markersAfterRestart = docAfterRestart.entries.filter(isP17RevocationMarker);
    assert.equal(markersAfterRestart.length, 1, "W25-4: the durable revocation marker SURVIVES the restart (re-read from the SAME dataDir)");
    assert.equal(markersAfterRestart[0].principalId, BETA, "W25-4: the surviving marker binds B");

    // ---- W25-5: reconnection (a FRESH authorizeOperator for B): NO admin
    //      authority. B "reconnects" (a NEW session) but carries NO privilege.
    const authBFresh = rig2.service.authorizeOperator(BETA);
    assert.ok(!authBFresh.ok, "W25-5: B's NEW authentication (reconnection) carries NO admin authority");
    assert.equal(codeOf(authBFresh), "administration_not_authorized", "W25-5: the fresh authentication is refused with administration_not_authorized");
    // B CANNOT administer over the reconnected session (a preview refuses).
    const pvBFresh = rig2.service.preview(PROPOSAL, BETA);
    assert.ok(!pvBFresh.ok, "W25-5: B CANNOT administer over the reconnected session (the preview is refused)");
    assert.equal(codeOf(pvBFresh), "administration_not_authorized", "W25-5: the preview refusal carries administration_not_authorized");

    // ---- W25-6: A's operation still ALLOWED (the recovery path).
    const authA = rig2.service.authorizeOperator(ALPHA);
    assert.ok(authA.ok, "W25-6: A's operation is ALLOWED after the restart (A remains authorized)");
    const pvA = rig2.service.preview(PROPOSAL, ALPHA);
    assert.ok(pvA.ok, "W25-6: A can administer (the preview is issued): " + (pvA.ok ? "" : pvA.reason));
    const apA = rig2.service.apply(PROPOSAL, unwrap(pvA, "W25-6: A's preview"), ALPHA);
    assert.ok(apA.ok, "W25-6: A's operation is ALLOWED (the apply succeeds): " + (apA.ok ? "" : apA.reason));

    // ---- W25-7: last-admin protection. After the revocation of B the
    //      effective set is [A] — A is the LAST admin. A attempting to remove
    //      the LAST admin (A itself) is REFUSED (PRESERVED).
    const revLast = rig2.service.revokeOperator(ALPHA, ALPHA);
    assert.ok(!revLast.ok, "W25-7: the attempt to remove the LAST admin is REFUSED");
    assert.equal(codeOf(revLast), "last_admin_operator_removal", "W25-7: the refusal carries the EXPLICIT last_admin_operator_removal code (the recovery-path protection)");
    // A RETAINS the access (the refusal preceded any mutation).
    assert.ok(rig2.service.authorizeOperator(ALPHA).ok, "W25-7: A RETAINS the access (the last-admin protection preserved the recovery path)");

    // ---- W25-8: explicit authorized restoration of B (access available
    //      again). The restoration is EXPLICIT + AUTHORIZED (A — the
    //      CURRENTLY authorized operator — restores B).
    const restore = rig2.service.restoreOperator(BETA, ALPHA);
    assert.ok(restore.ok, "W25-8: the explicit authorized restoration of B succeeds: " + (restore.ok ? "" : restore.reason));
    // B's access is available again.
    const authBRestored = rig2.service.authorizeOperator(BETA);
    assert.ok(authBRestored.ok, "W25-8: B's access is available again after the explicit authorized restoration");
    // The durable marker is REMOVED (the restoration is durable too).
    const docAfterRestore = readDoc(dataDir);
    const markersAfterRestore = docAfterRestore.entries.filter(isP17RevocationMarker);
    assert.equal(markersAfterRestore.length, 0, "W25-8: the durable revocation marker is REMOVED by the restoration (the restoration is durable)");
    // The restoration audits through the EXISTING sink.
    assert.ok(rig2.auditEvents.some((a) => a.event === "p17.operator_restored"), "W25-8: the restoration audits through the EXISTING sink");
    // The restored B is a FULL operator again (can administer).
    const pvBRestored = rig2.service.preview(PROPOSAL, BETA);
    assert.ok(pvBRestored.ok, "W25-8: the restored B can administer again (the preview is issued)");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W25-DASHBOARD — the dashboard.matrix surface: the projection is HOST-SIDE
// + ADMIN-ONLY (the explicitly-foreseen visibility perimeter). A privileged
// projection is NEVER exposed to an unauthorized principal; loss of admin
// authority NEVER leaves it accessible via a previous path.
// ===========================================================================

test("W25-DASHBOARD: the dashboard.matrix projection is HOST-SIDE + ADMIN-ONLY — the authenticated host operator reaches the projection; a paired device caller is REFUSED (the \"*\" fail-closed perimeter); the administration RPC surface is admin-only too; the gate-ABSENT gateway registers NEITHER RPC and creates NO p17 file (the production baseline is byte-identical)", async () => {
  const dirPresent = mkdtempSync(join(tmpdir(), "oi-p17r16-dash-present-"));
  const dirAbsent = mkdtempSync(join(tmpdir(), "oi-p17r16-dash-absent-"));
  let provider: { url: string; close: () => void } | null = null;
  let gw: Gateway | null = null;
  let gwAbsent: Gateway | null = null;
  let providerAbsent: { url: string; close: () => void } | null = null;
  try {
    // ---- THE GATE-PRESENT gateway: BOTH the dashboard + the administration
    //      gates are enabled (the additive, gated surfaces).
    provider = await controlledGatewayProvider();
    seedGatewayFiles(dirPresent, provider.url);
    gw = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p16Dashboard: {
        enabled: true,
        hostAuthorizedIdentities: ["admin"],
        administrationPolicy: ADMIN_POLICY,
        bindings: [BINDING],
      },
      p17Administration: {
        enabled: true,
        hostAuthorizedIdentities: ["admin", "admin-2"],
        administrationPolicy: ADMIN_POLICY,
        dynamicOperatorRevocation: true,
      },
    } as never, dirPresent);
    await gw.start();
    const port = gw.boundPort;

    // (a) POSITIVE CONTROL: the authenticated host operator (admin) reaches
    //     the dashboard.matrix projection (the HOST-SIDE projection of the
    //     host permission state).
    const adminMatrix = await tokenRpc(port, "dashboard.matrix", {});
    assert.ok(adminMatrix.ok, "W25-DASHBOARD: the authenticated host operator reaches the dashboard.matrix projection: " + String(adminMatrix.error ?? ""));
    const matrix = adminMatrix.result as { categories?: { id: string }[]; administrationAvailable?: boolean };
    assert.ok(Array.isArray(matrix.categories) && matrix.categories.some((c) => c.id === "administration"), "W25-DASHBOARD: the projection carries the administration category (the host-side projection of the host state)");

    // (b) THE VISIBILITY PERIMETER: a PAIRED DEVICE caller is REFUSED on
    //     dashboard.matrix (the RPC is unmapped "*" => fail-closed at the
    //     backend — the privileged projection is NEVER exposed to an
    //     unauthorized principal; NO WebUI involved).
    const dev = await pairDevice(port, ["read"]);
    const devMatrix = await deviceRpc(port, dev.secret, "dashboard.matrix", {});
    assert.ok(!devMatrix.ok, "W25-DASHBOARD: a paired device caller is REFUSED on dashboard.matrix (the admin-only perimeter)");
    assert.match(String(devMatrix.error ?? ""), /lacks scope/, "W25-DASHBOARD: the device refusal names the missing scope (the fail-closed perimeter)");

    // (c) THE ADMINISTRATION RPC SURFACE perimeter: the SAME device caller is
    //     REFUSED on administration.status (unmapped "*" => fail-closed).
    const devStatus = await deviceRpc(port, dev.secret, "administration.status", {});
    assert.ok(!devStatus.ok, "W25-DASHBOARD: a paired device caller is REFUSED on administration.status (the admin-only perimeter)");
    assert.match(String(devStatus.error ?? ""), /lacks scope/, "W25-DASHBOARD: the administration refusal names the missing scope");

    // (d) The administration surface is SERVED over the REAL RPC for the host
    //     operator (the gate-PRESENT RPC surface) + the runtime revocation
    //     works over the REAL RPC (the R10 seam the durable seam rides on).
    const status = await tokenRpc(port, "administration.status", {});
    assert.ok(status.ok, "W25-DASHBOARD: administration.status is served over the REAL RPC for the host operator: " + String(status.error ?? ""));
    const revRpc = await tokenRpc(port, "administration.revokeOperator", { target: "admin-2" });
    assert.ok(revRpc.ok, "W25-DASHBOARD: administration.revokeOperator works over the REAL RPC surface: " + String(revRpc.error ?? ""));
    const revVal = revRpc.result as { revoked?: boolean };
    assert.equal(revVal.revoked, true, "W25-DASHBOARD: the RPC revocation reports revoked:true");

    // ---- THE GATE-ABSENT gateway: NEITHER the dashboard NOR the
    //      administration RPC is registered + NO p17 file is created (the
    //      production baseline is byte-identical).
    providerAbsent = await controlledGatewayProvider();
    seedGatewayFiles(dirAbsent, providerAbsent.url);
    gwAbsent = new Gateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN } as never, dirAbsent);
    await gwAbsent.start();
    const absentMatrix = await tokenRpc(gwAbsent.boundPort, "dashboard.matrix", {});
    assert.ok(!absentMatrix.ok, "W25-DASHBOARD gate-ABSENT: dashboard.matrix is NOT registered (the router refuses — the baseline is byte-identical)");
    const absentStatus = await tokenRpc(gwAbsent.boundPort, "administration.status", {});
    assert.ok(!absentStatus.ok, "W25-DASHBOARD gate-ABSENT: administration.status is NOT registered (the router refuses — the baseline is byte-identical)");
    assert.ok(!existsSync(join(dirAbsent, "p17")), "W25-DASHBOARD gate-ABSENT: the gate-ABSENT gateway creates NO p17 file");
  } finally {
    if (gw) { try { await gw.stop(); } catch { /* already stopped */ } }
    if (gwAbsent) { try { await gwAbsent.stop(); } catch { /* already stopped */ } }
    if (provider) provider.close();
    if (providerAbsent) providerAbsent.close();
    rmSync(dirPresent, { recursive: true, force: true });
    rmSync(dirAbsent, { recursive: true, force: true });
  }
});

// ===========================================================================
// W25-MUT — the MUTATION CHECK: the durable reload is the LOAD-BEARING
// component. WITH the durable seam the restart KEEPS B revoked (the
// durability witness passes); WITHOUT it (the mutation — the durable reload
// disabled) the restart RE-ENABLES B (the durability witness FAILS). The
// contrast proves the witness is NEVER vacuous.
// ===========================================================================

test("W25-MUT: the durable reload is LOAD-BEARING — WITH the durable seam the restart KEEPS B revoked (the witness passes); WITHOUT it (the mutation: the durable reload disabled) the restart RE-ENABLES B (the durability witness FAILS) => reverting the mutation restores the pass", () => {
  // ---- THE PASSING DIRECTION (the durable seam PRESENT): the restart KEEPS
  //      B revoked (the W25-4 durability assertion holds).
  const dirDurable = mkdtempSync(join(tmpdir(), "oi-p17r16-mut-durable-"));
  // ---- THE MUTATION (the durable reload DISABLED: dynamic ONLY): the restart
  //      RE-ENABLES B (the W25-4 durability assertion would FAIL).
  const dirMutated = mkdtempSync(join(tmpdir(), "oi-p17r16-mut-mutated-"));
  try {
    // THE DURABLE DIRECTION: revoke B, restart, B REMAINS revoked.
    const rigD1 = buildRig(dirDurable, IDENTITIES, { dynamic: true, durable: true });
    const revD = rigD1.service.revokeOperator(BETA, ALPHA);
    assert.ok(revD.ok, "W25-MUT: the durable revocation works (the setup): " + (revD.ok ? "" : revD.reason));
    const rigD2 = buildRig(dirDurable, IDENTITIES, { dynamic: true, durable: true });
    const authD = rigD2.service.authorizeOperator(BETA);
    assert.ok(!authD.ok, "W25-MUT (the durable seam PRESENT): the restart KEEPS B revoked (the W25-4 durability witness PASSES)");
    assert.equal(codeOf(authD), "administration_not_authorized", "W25-MUT (the durable seam PRESENT): the post-restart refusal is administration_not_authorized");

    // THE MUTATION (the durable reload DISABLED): revoke B, restart, B is
    // RE-ENABLED (the W25-4 durability witness FAILS — the revocation was
    // runtime-only). This is the documented R10 honest limit the durable seam
    // fixes; observing it PROVES the durable reload is load-bearing.
    const rigM1 = buildRig(dirMutated, IDENTITIES, { dynamic: true });
    const revM = rigM1.service.revokeOperator(BETA, ALPHA);
    assert.ok(revM.ok, "W25-MUT: the runtime revocation works under the mutation (the setup): " + (revM.ok ? "" : revM.reason));
    assert.ok(!rigM1.service.authorizeOperator(BETA).ok, "W25-MUT: B loses access at runtime under the mutation (the R10 runtime revocation)");
    const rigM2 = buildRig(dirMutated, IDENTITIES, { dynamic: true });
    const authM = rigM2.service.authorizeOperator(BETA);
    assert.ok(authM.ok, "W25-MUT (the durable reload DISABLED): the restart RE-ENABLES B (the W25-4 durability witness FAILS under the mutation — the revocation was RUNTIME-ONLY; the durable reload is LOAD-BEARING)");
  } finally {
    rmSync(dirDurable, { recursive: true, force: true });
    rmSync(dirMutated, { recursive: true, force: true });
  }
});
