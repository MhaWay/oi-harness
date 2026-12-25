/**
 * G001-P17-R15 (P17-BC15 — P0 BLOCKING) — W24: the DURABLE ADMIN
 * REVOCATION (the revocation decision SURVIVES RESTART through the
 * EXISTING authoritative primitives).
 *
 * THE GAP (P17-BC15): in the R10 commit (f47f062) the dynamic operator
 * revocation works DURING the process lifetime, BUT a RESTART rebuilds
 * the admin set from the BASE configuration -> it can REACTIVATE a
 * previously revoked operator. For a personal assistant controlling
 * memory, devices and communications this is INCOMPATIBLE with a
 * permanent revocation.
 *
 * THE R15 CORRECTION — the OPT-IN seam `durableOperatorRevocation`
 * (rides the R10 `dynamicOperatorRevocation` seam; STRICTLY true on BOTH):
 *   1. the revocation DECISION is persisted through the EXISTING
 *      authoritative primitive (the P17AdminPolicyStore CAS — the SAME
 *      versioned document the administration surface already owns): a
 *      revocation lands BOTH on the runtime overlay AND as a RESERVED
 *      marker record inside the authoritative document. NO second IAM,
 *      NO independent parallel registry;
 *   2. a RESTART on the SAME dataDir RE-DERIVES the revocation set from
 *      the DURABLE document (the constructor re-reads it) — NO implicit
 *      re-enablement from the base host configuration;
 *   3. the restoration is EXCLUSIVE through an EXPLICIT, AUTHORIZED host
 *      decision (`restoreOperator` — the CURRENTLY authorized operator
 *      removes the durable revocation through the SAME CAS);
 *   4. an UNREADABLE / CORRUPT durable revocation state FAILS CLOSED
 *      (NO administration is derived — the base set is NEVER consulted
 *      as an implicit re-enablement).
 *
 * THE W24 WITNESS (8 MANDATORY steps + the integrated revocation/restore
 * verification — every step reaches the ACTUAL enforcement boundary with
 * a DIRECTLY-OBSERVED outcome; NEVER a vacuous assertion, NEVER a
 * textual reply as proof):
 *   W24-1  TWO initial admins (both operational);
 *   W24-2  revocation of B by A (B loses access IMMEDIATELY);
 *   W24-3  B's previous preview (REFUSED);
 *   W24-4  restart the SAME data directory (B REMAINS revoked);
 *   W24-5  new authentication of B (NO admin authority);
 *   W24-6  A's operation (ALLOWED);
 *   W24-7  attempt to remove the LAST admin (REFUSED);
 *   W24-8  explicit authorized restoration of B (access available again).
 *
 * THE INTEGRATED REVOCATION/RESTORE VERIFICATION (REV-G-001-65 §6):
 * deleting a P17 record CANNOT accidentally restore previously granted
 * privileges from the host configuration. THREE different operator
 * intentions:
 *   - revoke an authorization   -> prevent the interested operation;
 *   - revoke all access         -> prevent all new interested operations;
 *   - restore default settings   -> consciously reapply the host config.
 * Any restoration of default values is EXPLICIT and AUTHORIZED.
 *
 * THE SEAM PATTERN: opt-in. ABSENT => the R10 baseline stands
 * byte-identically (the revocation overlay is HOST-SIDE RUNTIME state and
 * a restart re-derives the base set — the documented R10 honest limit).
 * PRESENT => additive, reversible, fail-closed. The LAST-ADMIN protection
 * is PRESERVED. NO second IAM / NO new effect kernel / NO independent
 * parallel registry: the P17AdminPolicyStore CAS + the
 * P17AdministrationService + the GrantsStore are REUSED.
 *
 * HONEST LIMITS (documented precisely, never simulated):
 *   - the durable seam is a SERVICE-level opt-in: the production gateway
 *     config surface does NOT yet wire `durableOperatorRevocation` (the
 *     governed stack is UNTOUCHED by this tranche — the gateway wiring is
 *     the P18 adoption step, recorded here, never simulated);
 *   - a purely TEMPORARY suspension may eventually exist as a DISTINCT
 *     operation from this permanent revocation (recorded, never built);
 *   - the restart is an IN-PROCESS reconstruction of the authority-owning
 *     components (a FRESH P17AdminPolicyStore load + a FRESH
 *     P17AdministrationService) over the SAME dataDir — the EXACT
 *     reconstruction a gateway restart performs; a FULL process
 *     interruption is the R12 SIGKILL methodology (not this suite).
 *
 * OFFLINE: loopback only; synthetic identities; NO Spark inference; NO
 * real communication. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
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
import type { ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { TOKEN, tokenRpc, controlledGatewayProvider, seedGatewayFiles } from "../p16e/p16e-fixtures.ts";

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

/** A well-formed proposal (the unit of B's "previous preview"). */
const PROPOSAL = {
  target: "rec-witness",
  principalId: "principal:whatsapp:acct-witness:sender:snd-witness",
  profile: "contact" as const,
  policy: { actionWhitelist: ["chat"], authorizedRecipients: ["conv-witness"] },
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

function buildRig(dataDir: string, identities: readonly string[], opts: { dynamic?: boolean; durable?: boolean } = {}): Rig {
  const store = new P17AdminPolicyStore({ dataDir });
  const auditEvents: Array<{ event: string; meta?: Record<string, unknown> }> = [];
  const invalidationEvents: Array<Record<string, unknown>> = [];
  const service = new P17AdministrationService({
    store,
    hostAuthorizedIdentities: () => [...identities],
    administrationPolicy: ADMIN_POLICY,
    grants: new GrantsStore(dataDir),
    devices: { all: () => [] },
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
// W24 — THE 8-STEP DURABLE ADMIN REVOCATION CHAIN.
// ===========================================================================

test("W24: the DURABLE admin revocation — TWO admins -> A revokes B (B loses access IMMEDIATELY) -> B's previous preview REFUSED -> restart the SAME dataDir (B REMAINS revoked) -> new authentication of B (NO admin authority) -> A's operation ALLOWED -> remove the LAST admin REFUSED -> explicit authorized restoration of B (access available again)", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p17r15-w24-"));
  try {
    // ---- W24-1: TWO initial admins (both operational). B's preview is
    //      issued HERE (while B is operational) — the "previous preview"
    //      of W24-3.
    const rig1 = buildRig(dataDir, IDENTITIES, { dynamic: true, durable: true });
    assert.ok(rig1.service.authorizeOperator(ALPHA).ok, "W24-1: A (alpha) is operational (the administration surface authorizes A)");
    assert.ok(rig1.service.authorizeOperator(BETA).ok, "W24-1: B (beta) is operational (the administration surface authorizes B)");
    const pvBeta = rig1.service.preview(PROPOSAL, BETA);
    assert.ok(pvBeta.ok, "W24-1: B's preview is issued WHILE B is operational: " + (pvBeta.ok ? "" : pvBeta.reason));
    const betaPreview = unwrap(pvBeta, "W24-1: B's preview");

    // ---- W24-2: revocation of B by A (B loses access IMMEDIATELY).
    const rev = rig1.service.revokeOperator(BETA, ALPHA);
    assert.ok(rev.ok, "W24-2: A revokes B through the AUTHORITATIVE mechanism: " + (rev.ok ? "" : rev.reason));
    const revVal = unwrap(rev, "W24-2: the revocation");
    // B loses access IMMEDIATELY (the SAME process — NO restart needed).
    const authBAfterRev = rig1.service.authorizeOperator(BETA);
    assert.ok(!authBAfterRev.ok, "W24-2: B loses access IMMEDIATELY after the revocation (NO restart necessary)");
    assert.equal(codeOf(authBAfterRev), "administration_not_authorized", "W24-2: the refusal carries the EXPLICIT administration_not_authorized code");
    // The revocation audits + invalidates through the EXISTING direction.
    assert.ok(rig1.auditEvents.some((a) => a.event === "p17.operator_revoked"), "W24-2: the revocation audits through the EXISTING sink");
    assert.ok(rig1.invalidationEvents.some((e) => e.reason === "operator_privilege_loss"), "W24-2: the revocation invalidates through the EXISTING host-authenticated direction");
    // THE DURABILITY EVIDENCE: the revocation decision is persisted as a
    // RESERVED marker record inside the authoritative document (the
    // EXISTING CAS — NO second IAM, NO parallel registry).
    const docAfterRev = readDoc(dataDir);
    const markers = docAfterRev.entries.filter(isP17RevocationMarker);
    assert.equal(markers.length, 1, "W24-2: the revocation decision is persisted as EXACTLY ONE reserved marker record");
    assert.equal(markers[0].principalId, BETA, "W24-2: the marker binds the revoked identity");
    assert.ok(markers[0].id.startsWith(P17_REVOCATION_ID_PREFIX), "W24-2: the marker carries the reserved id prefix");
    assert.equal(markers[0].note, P17_REVOCATION_NOTE, "W24-2: the marker carries the reserved note");

    // ---- W24-3: B's previous preview (REFUSED). The apply with the
    //      PRE-revocation preview handle (valid moments before) is
    //      refused: the authority re-review (BC01 step 1) lands FIRST.
    const apBeta = rig1.service.apply(PROPOSAL, betaPreview, BETA);
    assert.ok(!apBeta.ok, "W24-3: B's previous preview (the pre-revocation handle) is REFUSED by the backend");
    assert.equal(codeOf(apBeta), "administration_not_authorized", "W24-3: the refusal is the AUTHORITY refusal (the operator lost the host authorization — the re-review lands FIRST)");
    // The refused confirmation caused ZERO mutations (the store version is
    // UNCHANGED by the refused apply — the marker from W24-2 is the ONLY
    // durable change).
    const docAfterRefused = readDoc(dataDir);
    assert.equal(docAfterRefused.version, docAfterRev.version, "W24-3: the refused confirmation caused ZERO store-version movement");

    // ---- W24-4: restart the SAME data directory (B REMAINS revoked).
    //      The restart = a FRESH P17AdminPolicyStore load + a FRESH
    //      P17AdministrationService over the SAME dataDir (the EXACT
    //      reconstruction a gateway restart performs).
    const rig2 = buildRig(dataDir, IDENTITIES, { dynamic: true, durable: true });
    // B REMAINS revoked after the restart (NO implicit re-enablement).
    const authBAfterRestart = rig2.service.authorizeOperator(BETA);
    assert.ok(!authBAfterRestart.ok, "W24-4: B REMAINS revoked after the restart on the SAME dataDir (NO implicit re-enablement)");
    assert.equal(codeOf(authBAfterRestart), "administration_not_authorized", "W24-4: the post-restart refusal carries administration_not_authorized");
    // A REMAINS authorized (the recovery path stands).
    assert.ok(rig2.service.authorizeOperator(ALPHA).ok, "W24-4: A REMAINS authorized after the restart");
    // The durable marker SURVIVES the restart (re-read from disk).
    const docAfterRestart = readDoc(dataDir);
    const markersAfterRestart = docAfterRestart.entries.filter(isP17RevocationMarker);
    assert.equal(markersAfterRestart.length, 1, "W24-4: the durable revocation marker SURVIVES the restart (re-read from the SAME dataDir)");
    assert.equal(markersAfterRestart[0].principalId, BETA, "W24-4: the surviving marker binds B");

    // ---- W24-5: new authentication of B (NO admin authority). B
    //      "re-authenticates" (a FRESH authorizeOperator — the new
    //      session) but carries NO admin authority.
    const authBFresh = rig2.service.authorizeOperator(BETA);
    assert.ok(!authBFresh.ok, "W24-5: B's NEW authentication carries NO admin authority (the revocation is durable)");
    assert.equal(codeOf(authBFresh), "administration_not_authorized", "W24-5: the fresh authentication is refused with administration_not_authorized");
    // B can NOT administer (a preview / consult is refused).
    const pvBFresh = rig2.service.preview(PROPOSAL, BETA);
    assert.ok(!pvBFresh.ok, "W24-5: B CANNOT administer after the fresh authentication (the preview is refused)");
    assert.equal(codeOf(pvBFresh), "administration_not_authorized", "W24-5: the preview refusal carries administration_not_authorized");

    // ---- W24-6: A's operation (ALLOWED).
    const authA = rig2.service.authorizeOperator(ALPHA);
    assert.ok(authA.ok, "W24-6: A's operation is ALLOWED after the restart (A remains authorized)");
    const pvA = rig2.service.preview(PROPOSAL, ALPHA);
    assert.ok(pvA.ok, "W24-6: A can administer (the preview is issued): " + (pvA.ok ? "" : pvA.reason));
    const apA = rig2.service.apply(PROPOSAL, unwrap(pvA, "W24-6: A's preview"), ALPHA);
    assert.ok(apA.ok, "W24-6: A's operation is ALLOWED (the apply succeeds): " + (apA.ok ? "" : apA.reason));

    // ---- W24-7: attempt to remove the LAST admin (REFUSED). After the
    //      revocation of B, the effective set is [A] — A is the LAST
    //      admin. A attempting to remove the LAST admin (A itself) is
    //      REFUSED (the last-admin protection — PRESERVED).
    const revLast = rig2.service.revokeOperator(ALPHA, ALPHA);
    assert.ok(!revLast.ok, "W24-7: the attempt to remove the LAST admin is REFUSED");
    assert.equal(codeOf(revLast), "last_admin_operator_removal", "W24-7: the refusal carries the EXPLICIT last_admin_operator_removal code (the recovery-path protection)");
    // A RETAINS the access (the refusal preceded any mutation).
    assert.ok(rig2.service.authorizeOperator(ALPHA).ok, "W24-7: A RETAINS the access (the last-admin protection preserved the recovery path)");

    // ---- W24-8: explicit authorized restoration of B (access available
    //      again). The restoration is EXPLICIT + AUTHORIZED (A — the
    //      CURRENTLY authorized operator — restores B).
    const restore = rig2.service.restoreOperator(BETA, ALPHA);
    assert.ok(restore.ok, "W24-8: the explicit authorized restoration of B succeeds: " + (restore.ok ? "" : restore.reason));
    const restoreVal = unwrap(restore, "W24-8: the restoration");
    // B's access is available again.
    const authBRestored = rig2.service.authorizeOperator(BETA);
    assert.ok(authBRestored.ok, "W24-8: B's access is available again after the explicit authorized restoration");
    // The durable marker is REMOVED (the restoration is durable too).
    const docAfterRestore = readDoc(dataDir);
    const markersAfterRestore = docAfterRestore.entries.filter(isP17RevocationMarker);
    assert.equal(markersAfterRestore.length, 0, "W24-8: the durable revocation marker is REMOVED by the restoration (the restoration is durable)");
    // The restoration audits + invalidates through the EXISTING direction.
    assert.ok(rig2.auditEvents.some((a) => a.event === "p17.operator_restored"), "W24-8: the restoration audits through the EXISTING sink");
    // The restored B is a FULL operator again (can administer).
    const pvBRestored = rig2.service.preview(PROPOSAL, BETA);
    assert.ok(pvBRestored.ok, "W24-8: the restored B can administer again (the preview is issued)");
    void revVal; void restoreVal;
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W24-RESTORE-VERIFY — the INTEGRATED revocation/restore verification
// (REV-G-001-65 §6): deleting a P17 record CANNOT accidentally restore
// previously granted privileges from the host configuration. THREE
// different operator intentions + the EXPLICIT/AUTHORIZED restoration.
// ===========================================================================

test("W24-RESTORE-VERIFY: revoke an authorization PREVENTS the interested operation; revoke ALL access PREVENTS all new interested operations; restore default settings CONSCIOUSLY re-applies the host config (EXPLICIT + AUTHORIZED); deleting a P17 record CANNOT accidentally restore privileges (the marker is untouchable through the policy path; an unreadable state FAILS CLOSED)", () => {
  const dir1 = mkdtempSync(join(tmpdir(), "oi-p17r15-rv1-"));
  const dir2 = mkdtempSync(join(tmpdir(), "oi-p17r15-rv2-"));
  const dir3 = mkdtempSync(join(tmpdir(), "oi-p17r15-rv3-"));
  const dir4 = mkdtempSync(join(tmpdir(), "oi-p17r15-rv4-"));
  try {
    // ---- INTENT 1 + 2: revoke an authorization / revoke ALL access.
    const rig1 = buildRig(dir1, IDENTITIES, { dynamic: true, durable: true });
    // The positive control: BEFORE the revocation B's operation is admitted.
    const pvBefore = rig1.service.preview(PROPOSAL, BETA);
    assert.ok(pvBefore.ok, "INTENT-1 positive control: BEFORE the revocation B's operation is admitted (the preview is issued)");
    // A revokes B (revoke an authorization / revoke B's access).
    const rev1 = rig1.service.revokeOperator(BETA, ALPHA);
    assert.ok(rev1.ok, "INTENT-1: A revokes B's authorization: " + (rev1.ok ? "" : rev1.reason));
    // INTENT 1: the INTERESTED operation is now PREVENTED.
    const pvAfter = rig1.service.preview(PROPOSAL, BETA);
    assert.ok(!pvAfter.ok, "INTENT-1: revoking the authorization PREVENTS the interested operation (B's preview is refused)");
    assert.equal(codeOf(pvAfter), "administration_not_authorized", "INTENT-1: the prevention carries administration_not_authorized");
    // INTENT 2: ALL NEW interested operations of B are prevented.
    const apB = rig1.service.apply(PROPOSAL, { previewId: "x", identity: { proposalHash: "", operatorAuthorityHash: "", dependencyHash: "", expectedVersion: 0, issuedAt: 0 } }, BETA);
    assert.ok(!apB.ok, "INTENT-2: B's NEW apply is prevented (all access revoked)");
    assert.equal(codeOf(apB), "administration_not_authorized", "INTENT-2: the apply prevention lands at the authority re-review (BC01 step 1)");
    const invB = rig1.service.invalidate("operator_privilege_loss", BETA);
    assert.ok(!invB.ok, "INTENT-2: B CANNOT push an invalidation (all access revoked)");
    assert.equal(codeOf(invB), "administration_not_authorized", "INTENT-2: the invalidation prevention carries administration_not_authorized");

    // ---- INTENT 3: restore default settings -> consciously reapply the
    //      host configuration. EXPLICIT + AUTHORIZED (A decides; B's
    //      default host-authorized state is re-applied).
    const restore = rig1.service.restoreOperator(BETA, ALPHA);
    assert.ok(restore.ok, "INTENT-3: the EXPLICIT + AUTHORIZED restoration re-applies B's host-authorized state: " + (restore.ok ? "" : restore.reason));
    assert.ok(rig1.service.authorizeOperator(BETA).ok, "INTENT-3: B's host-authorized state is re-applied (B is operational again)");

    // ---- INTENT 3 (authorized-only): a REVOKED operator CANNOT restore
    //      (the restoration is EXCLUSIVELY through an AUTHORIZED decision).
    const rig2 = buildRig(dir2, IDENTITIES, { dynamic: true, durable: true });
    const rev2 = rig2.service.revokeOperator(BETA, ALPHA);
    assert.ok(rev2.ok, "INTENT-3: B is revoked (the setup for the unauthorized-restorer proof)");
    const restoreByB = rig2.service.restoreOperator(BETA, BETA);
    assert.ok(!restoreByB.ok, "INTENT-3: a REVOKED operator CANNOT restore (the restoration is EXCLUSIVELY through an AUTHORIZED host decision)");
    assert.equal(codeOf(restoreByB), "administration_not_authorized", "INTENT-3: the unauthorized restoration lands at the authority re-review");

    // ---- DELETING a P17 record CANNOT accidentally restore privileges.
    //      (a) The policy-proposal path CANNOT target the durable
    //      revocation marker (the marker is RESERVED — managed exclusively
    //      through the operator-revocation mechanism).
    const rig3 = buildRig(dir3, IDENTITIES, { dynamic: true, durable: true });
    const rev3 = rig3.service.revokeOperator(BETA, ALPHA);
    assert.ok(rev3.ok, "no-accidental-restore: B is revoked (the marker exists)");
    const doc3 = readDoc(dir3);
    const marker3 = doc3.entries.find(isP17RevocationMarker);
    assert.ok(marker3 !== undefined, "no-accidental-restore: the marker exists on disk");
    // The policy-revocation path (the SAME apply path the `revoke` RPC
    // rides) targeting the marker id is REFUSED.
    const revokeMarker = rig3.service.apply({ target: marker3!.id, principalId: marker3!.principalId, profile: marker3!.profile, revoke: true }, { previewId: "x", identity: { proposalHash: "", operatorAuthorityHash: "", dependencyHash: "", expectedVersion: doc3.version, issuedAt: 0 } }, ALPHA);
    assert.ok(!revokeMarker.ok, "no-accidental-restore: the policy path CANNOT revoke the durable marker (deleting a P17 record can NEVER accidentally restore a revoked operator)");
    assert.equal(codeOf(revokeMarker), "proposal_invalid", "no-accidental-restore: the refusal is proposal_invalid (the marker is RESERVED)");
    // The marker SURVIVES (the revocation stands).
    const doc3b = readDoc(dir3);
    assert.ok(doc3b.entries.some(isP17RevocationMarker), "no-accidental-restore: the marker SURVIVES the refused policy-path attempt");
    assert.ok(!rig3.service.authorizeOperator(BETA).ok, "no-accidental-restore: B REMAINS revoked (no accidental restoration)");

    // ---- (b) An UNREADABLE / CORRUPT durable revocation state FAILS
    //      CLOSED (NO administration is derived — the base set is NEVER
    //      an implicit re-enablement).
    const rig4 = buildRig(dir4, IDENTITIES, { dynamic: true, durable: true });
    const rev4 = rig4.service.revokeOperator(BETA, ALPHA);
    assert.ok(rev4.ok, "fail-closed: B is revoked (the setup)");
    // CORRUPT the authoritative document on disk (tamper with the entries
    // WITHOUT re-computing the content hash — the load re-verifies it).
    const docPath = join(dir4, "p17", "admin-policy.json");
    const docRaw = JSON.parse(readFileSync(docPath, "utf8")) as { entries: unknown[] };
    docRaw.entries = []; // tamper: drop the entries (the content hash now mismatches)
    writeFileSync(docPath, JSON.stringify(docRaw, null, 2), "utf8");
    // A FRESH service over the SAME dataDir re-reads the CORRUPT state.
    const rig4b = buildRig(dir4, IDENTITIES, { dynamic: true, durable: true });
    const authA = rig4b.service.authorizeOperator(ALPHA);
    assert.ok(!authA.ok, "fail-closed: an UNREADABLE/CORRUPT durable revocation state FAILS CLOSED (NO administration is derived)");
    assert.equal(codeOf(authA), "revocation_state_unreadable", "fail-closed: the refusal carries the EXPLICIT revocation_state_unreadable code");
    const authBfc = rig4b.service.authorizeOperator(BETA);
    assert.ok(!authBfc.ok, "fail-closed: B is NOT implicitly re-enabled by an unreadable state");
    assert.equal(codeOf(authBfc), "revocation_state_unreadable", "fail-closed: B's authorization also fails closed (the base set is NEVER an implicit re-enablement)");
    // The restoration is ALSO refused on an unreadable state.
    const restoreFc = rig4b.service.restoreOperator(BETA, ALPHA);
    assert.ok(!restoreFc.ok, "fail-closed: the restoration is REFUSED on an unreadable state (fail closed)");
    assert.equal(codeOf(restoreFc), "revocation_state_unreadable", "fail-closed: the restoration refusal carries revocation_state_unreadable");
  } finally {
    for (const d of [dir1, dir2, dir3, dir4]) rmSync(d, { recursive: true, force: true });
  }
});

// ===========================================================================
// W24-SEAM — the SEAM PATTERN (opt-in; ABSENT => the baseline stands
// byte-identically) + the R10-LIMIT CONTRAST (the problem R15 fixes) +
// the REAL-Gateway grounding.
// ===========================================================================

test("W24-SEAM: the durable seam is OPT-IN — ABSENT => the R10 baseline stands (a restart RE-ENABLES a revoked operator: the documented R10 limit); durable WITHOUT dynamic is INERT; a non-true value is INERT; the gate-ABSENT gateway creates NO p17 file and the gate-PRESENT gateway serves the administration surface + the runtime revocation over the REAL RPC", async () => {
  const dirA = mkdtempSync(join(tmpdir(), "oi-p17r15-seamA-"));
  const dirB = mkdtempSync(join(tmpdir(), "oi-p17r15-seamB-"));
  const dirC = mkdtempSync(join(tmpdir(), "oi-p17r15-seamC-"));
  const dirD1 = mkdtempSync(join(tmpdir(), "oi-p17r15-seamD1-"));
  const dirD2 = mkdtempSync(join(tmpdir(), "oi-p17r15-seamD2-"));
  let providerD1: { close(): void } | null = null;
  let providerD2: { close(): void } | null = null;
  let gwD1: Gateway | null = null;
  let gwD2: Gateway | null = null;
  try {
    // ---- ROW A: the R10-LIMIT CONTRAST — WITHOUT the durable seam, a
    //      revocation is HOST-SIDE RUNTIME state: a restart RE-ENABLES the
    //      revoked operator (the documented R10 honest limit — the problem
    //      R15 fixes).
    const rigA1 = buildRig(dirA, IDENTITIES, { dynamic: true });
    const revA = rigA1.service.revokeOperator(BETA, ALPHA);
    assert.ok(revA.ok, "ROW A: the runtime revocation works (R10): " + (revA.ok ? "" : revA.reason));
    assert.ok(!rigA1.service.authorizeOperator(BETA).ok, "ROW A: B loses access at runtime (R10)");
    // The restart (a FRESH service over the SAME dataDir).
    const rigA2 = buildRig(dirA, IDENTITIES, { dynamic: true });
    assert.ok(rigA2.service.authorizeOperator(BETA).ok, "ROW A (the R10 LIMIT): WITHOUT the durable seam, a restart RE-ENABLES the revoked operator — the revocation was RUNTIME-ONLY (the problem R15 fixes)");

    // ---- ROW B: durable WITHOUT dynamic => INERT (the revocation entry
    //      refuses; there is NO revocation to restore).
    const rigB = buildRig(dirB, IDENTITIES, { dynamic: false, durable: true });
    const revB = rigB.service.revokeOperator(BETA, ALPHA);
    assert.ok(!revB.ok, "ROW B: durable WITHOUT dynamic => the revocation entry is INERT");
    assert.equal(codeOf(revB), "revocation_not_enabled", "ROW B: the inert refusal carries revocation_not_enabled");
    const restB = rigB.service.restoreOperator(BETA, ALPHA);
    assert.ok(!restB.ok, "ROW B: durable WITHOUT dynamic => the restoration entry is INERT");
    assert.equal(codeOf(restB), "restoration_not_enabled", "ROW B: the inert restoration refusal carries restoration_not_enabled");

    // ---- ROW C: a non-true durable value => INERT (the R10 baseline:
    //      the runtime revocation works but NO marker is persisted).
    const rigC = buildRig(dirC, IDENTITIES, { dynamic: true, durable: false });
    const revC = rigC.service.revokeOperator(BETA, ALPHA);
    assert.ok(revC.ok, "ROW C: the runtime revocation works (the non-true durable value leaves the R10 baseline)");
    assert.ok(!existsSync(join(dirC, "p17", "admin-policy.json")), "ROW C: a non-true durable value => the seam is INERT (NO marker persisted)");

    // ---- ROW D: the REAL-Gateway grounding.
    // (D1) the gate-ABSENT gateway creates NO p17 file (the production
    //      baseline is byte-identical).
    providerD1 = await controlledGatewayProvider();
    seedGatewayFiles(dirD1, providerD1.url);
    gwD1 = new Gateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN } as never, dirD1);
    await gwD1.start();
    assert.ok(!existsSync(join(dirD1, "p17")), "ROW D1: the gate-ABSENT gateway creates NO p17 file (the production baseline is byte-identical)");

    // (D2) the gate-PRESENT gateway serves the administration surface +
    //      the runtime revocation over the REAL RPC surface (the R10 seam
    //      the durable seam rides on top of).
    providerD2 = await controlledGatewayProvider();
    seedGatewayFiles(dirD2, providerD2.url);
    gwD2 = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      p17Administration: {
        enabled: true,
        hostAuthorizedIdentities: ["admin", "admin-2"],
        administrationPolicy: ADMIN_POLICY,
        dynamicOperatorRevocation: true,
      },
    } as never, dirD2);
    await gwD2.start();
    const st = await tokenRpc(gwD2.boundPort, "administration.status");
    assert.ok(st.ok, "ROW D2: the gate-PRESENT gateway serves the administration surface over the REAL RPC: " + String(st.error ?? ""));
    const revRpc = await tokenRpc(gwD2.boundPort, "administration.revokeOperator", { target: "admin-2" });
    assert.ok(revRpc.ok, "ROW D2: administration.revokeOperator works over the REAL RPC surface (the R10 runtime revocation): " + String(revRpc.error ?? ""));
    const revRpcVal = revRpc.result as { revoked: boolean };
    assert.equal(revRpcVal.revoked, true, "ROW D2: the RPC revocation reports revoked:true");
  } finally {
    if (gwD1) { try { await gwD1.stop(); } catch { /* already stopped */ } }
    if (gwD2) { try { await gwD2.stop(); } catch { /* already stopped */ } }
    if (providerD1) providerD1.close();
    if (providerD2) providerD2.close();
    for (const d of [dirA, dirB, dirC, dirD1, dirD2]) rmSync(d, { recursive: true, force: true });
  }
});
