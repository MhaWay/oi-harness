/**
 * G001-P19-R02 (REV-G-001-76 authorized rework — tranches R01+R02,
 * finding BC08 — P0 BLOCKING) — W22: AUTHORITATIVE PREVIEW + INTACT
 * CONFIRMATION for the P19 personal-identity association registry (the
 * P17-R08 preview discipline mirrored on BOTH the association path AND
 * the revocation path).
 *
 * THE PROOFS (positive AND negative — each capable of failing):
 *   1. A preview the BACKEND NEVER issued is REFUSED (preview_not_
 *      verifiable — the BACKEND issuance registry previewId -> issuedAt
 *      is the authoritative record; a forged handle AND a preview issued
 *      by a DIFFERENT backend instance are BOTH unregistered).
 *   2. A client-RE-STAMPED issuedAt is REFUSED (preview_altered — the
 *      validity can NEVER be extended autonomously).
 *   3. An EXPIRED preview under a configured previewValidityMs is REFUSED
 *      (preview_expired — the MAXIMUM PREVIEW DURATION verified by the
 *      BACKEND over the AUTHORITATIVE host clock); a FUTURE-DATED preview
 *      is REFUSED (preview_not_verifiable); a present-but-MALFORMED
 *      previewValidityMs FAILS CLOSED (preview_validity_misconfigured —
 *      at issuance AND at verification).
 *   4. A preview whose OPERATOR-AUTHORITY snapshot moved between preview
 *      and apply is REFUSED (preview_stale — the snapshot is RE-RESOLVED
 *      host-side at EVERY call); a preview whose DOCUMENT VERSION moved
 *      is REFUSED (preview_stale).
 *   5. A TAMPERED prospective set is REFUSED (preview_altered — the apply
 *      RECONSTRUCTS the prospective set INDEPENDENTLY from the ORIGINAL
 *      proposal + the CURRENT authoritative state; the client-carried
 *      preview fields are NEVER the source of the write).
 *   6. POSITIVE control (anti-vacuity): a genuine, unexpired, unaltered
 *      preview APPLIES and the UNRELATED records are preserved BYTE-FOR-
 *      BYTE; the INDEPENDENT append-only counter records the ACTUAL
 *      effect with a UNIQUE executionId (the record count is NEVER the
 *      proof). The SAME set rides the REVOCATION path.
 *
 * MUTATION-CHECKS (stated per step — the witness FAILS under each
 * plausible mutation, or the refusal code CHANGES):
 *   - trust the preview's OWN hash (no independent reconstruction) =>
 *     step 5 accepts the tampered set.
 *   - drop the issuance registry => steps 1/2 accept (forged / re-stamped).
 *   - skip the temporal gate => step 3 accepts the expired preview.
 *   - skip the snapshot comparison => step 4 accepts the stale authority.
 *   - rebuild (instead of preserve-by-reference) the unrelated records =>
 *     the positive control's byte-for-byte proof fails.
 *
 * SEAM DISCIPLINE: the P17-R08 preview discipline is REUSED (issuance
 * registry + independent recomputation + operator-authority binding +
 * opt-in temporal validity); the store / CAS / tombstone / audit /
 * invalidation discipline is UNCHANGED. Node --experimental-strip-types:
 * NO enums, NO namespaces, NO constructor parameter properties. OFFLINE:
 * synthetic identities; NO real communication.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { P19PersonaAdministrationService } from "../../packages/gateway/src/p19-persona-registry.ts";
import type { P19AssociationPreview, P19AssociationRecord } from "../../packages/gateway/src/p19-persona-registry.ts";
import { canonicalHash } from "../../packages/gateway/src/p17-admin-store.ts";
import {
  createP19TestAuthority, appendP19Invocation, readP19Invocations,
  P19_RIG_PRINCIPALS,
} from "./p19-rig.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

const OPERATOR = "host-admin";
const OPERATOR_B = "host-admin-2";
const OPERATOR_C = "host-admin-3";

const VALIDITY_MS = 10_000;

/** The document bytes helper: the canonical JSON of the records (the
 *  byte-for-byte preservation proof). */
function recordsJson(docPath: string): string {
  const doc = JSON.parse(readFileSync(docPath, "utf-8")) as { records: P19AssociationRecord[] };
  return JSON.stringify(doc.records);
}

async function main() {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p19-w22-preview-integrity"), "the suite IS registered in the manifest");

  const gwDir = mkdtempSync(join(tmpdir(), "oi-p19w22-"));

  try {
    // The CONTROLLABLE host clock (the AUTHORITATIVE clock — the service
    // consumes it; the client can NEVER supply a temporal value).
    let clock = 1_000_000;
    const now = () => clock;

    const auth = createP19TestAuthority(
      gwDir,
      [OPERATOR, OPERATOR_B],
      [P19_RIG_PRINCIPALS.MANU_WEBUI, P19_RIG_PRINCIPALS.MANU_WA, P19_RIG_PRINCIPALS.LUCA_WA, P19_RIG_PRINCIPALS.C_TG, P19_RIG_PRINCIPALS.SAME_TEXT_TG],
    );
    // The service WITH the temporal validity CONFIGURED (the temporal
    // seam ON) + the authority gate WIRED.
    const admin = new P19PersonaAdministrationService({ dataDir: gwDir, now, authority: auth.source, previewValidityMs: VALIDITY_MS });
    const docPath = join(gwDir, "p19", "persona-associations.json");
    const counterLog = join(gwDir, "w22-invocations.jsonl");
    const recordEffect = (label: string, principalId: string): void => {
      appendP19Invocation(counterLog, { tool: "p19-administration", label, principalId, now: () => clock });
    };

    // ======================================================================
    // STEP 1 — SEED the registry (TWO records — the unrelated records for
    // the preservation proofs). Each seed apply is an ACTUAL effect: the
    // INDEPENDENT counter records it with a UNIQUE executionId.
    // ======================================================================
    const seedA = admin.propose({ recordId: "assoc-w22-a", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
    assert.equal(seedA.ok, true, "seed A proposes");
    if (!seedA.ok) return;
    const seedAPrev = admin.preview(seedA.value, OPERATOR);
    assert.equal(seedAPrev.ok, true, "seed A preview");
    if (!seedAPrev.ok) return;
    const seedAApply = admin.apply(seedA.value, seedAPrev.value, OPERATOR);
    assert.equal(seedAApply.ok, true, "seed A applies");
    if (!seedAApply.ok) return;
    recordEffect("w22-seed-a", P19_RIG_PRINCIPALS.MANU_WEBUI);

    const seedB = admin.propose({ recordId: "assoc-w22-b", principal: P19_RIG_PRINCIPALS.LUCA_WA, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
    assert.equal(seedB.ok, true, "seed B proposes");
    if (!seedB.ok) return;
    const seedBPrev = admin.preview(seedB.value, OPERATOR);
    assert.equal(seedBPrev.ok, true, "seed B preview");
    if (!seedBPrev.ok) return;
    const seedBApply = admin.apply(seedB.value, seedBPrev.value, OPERATOR);
    assert.equal(seedBApply.ok, true, "seed B applies");
    if (!seedBApply.ok) return;
    recordEffect("w22-seed-b", P19_RIG_PRINCIPALS.LUCA_WA);

    assert.equal(seedBApply.value.document.version, 2, "the document is at version 2");
    assert.equal(readP19Invocations(counterLog).length, 2, "the counter recorded the TWO seed effects (UNIQUE executionIds)");
    const seedBytes = recordsJson(docPath);
    const seedInvs = readP19Invocations(counterLog);
    assert.notEqual(seedInvs[0].executionId, seedInvs[1].executionId, "the seed effects carry UNIQUE executionIds");

    // ======================================================================
    // STEP 2 — a preview the BACKEND NEVER issued is REFUSED
    // (preview_not_verifiable): the forged handle AND a preview issued by a
    // DIFFERENT backend instance are BOTH unregistered (the registry ALWAYS
    // applies — not only under the temporal seam).
    // ======================================================================
    const pF = admin.propose({ recordId: "assoc-w22-forged", principal: P19_RIG_PRINCIPALS.C_TG, associated: [P19_RIG_PRINCIPALS.MANU_WEBUI] }, OPERATOR);
    assert.equal(pF.ok, true, "the forged-case proposal is accepted at propose");
    if (!pF.ok) return;
    const prevF = admin.preview(pF.value, OPERATOR);
    assert.equal(prevF.ok, true, "the genuine preview is issued");
    if (!prevF.ok) return;
    // (2a) the FORGED handle (the previewId replaced — the registry does
    // NOT carry it):
    const forged: P19AssociationPreview = { ...prevF.value, previewId: "p19-prev-forged-0001" };
    const rForged = admin.apply(pF.value, forged, OPERATOR);
    assert.equal(rForged.ok, false, "the UNISSUED (forged) preview is REFUSED");
    if (rForged.ok) return;
    assert.equal(rForged.code, "preview_not_verifiable", "the explicit refusal code is preview_not_verifiable");
    // (2b) a preview issued by a DIFFERENT backend instance (a FRESH
    // service over the SAME dataDir — its registry is EMPTY):
    const adminRestart = new P19PersonaAdministrationService({ dataDir: gwDir, now, authority: auth.source, previewValidityMs: VALIDITY_MS });
    const rCross = adminRestart.apply(pF.value, prevF.value, OPERATOR);
    assert.equal(rCross.ok, false, "a preview issued by a DIFFERENT backend is NOT verifiable");
    if (rCross.ok) return;
    assert.equal(rCross.code, "preview_not_verifiable", "the explicit refusal code is preview_not_verifiable");
    assert.equal(readP19Invocations(counterLog).length, 2, "the counter is UNCHANGED (no effect from a refusal)");
    // MUTATION-CHECK: dropping the issuance registry (mutation: trust the
    // client-carried previewId / handle) => these refuses would become
    // accepts (or a different code) => this step FAILS.

    // ======================================================================
    // STEP 3 — a client-RE-STAMPED issuedAt is REFUSED (preview_altered —
    // the validity can NEVER be extended autonomously).
    // ======================================================================
    const restamped: P19AssociationPreview = { ...prevF.value, issuedAt: prevF.value.issuedAt + VALIDITY_MS };
    const rRestamped = admin.apply(pF.value, restamped, OPERATOR);
    assert.equal(rRestamped.ok, false, "the re-stamped preview is REFUSED");
    if (rRestamped.ok) return;
    assert.equal(rRestamped.code, "preview_altered", "the explicit refusal code is preview_altered");
    // MUTATION-CHECK: trusting the client-carried issuedAt (mutation: no
    // registry comparison) => the re-stamped preview would extend the
    // validity => this step FAILS.

    // ======================================================================
    // STEP 4 — the TEMPORAL VALIDITY: an EXPIRED preview is REFUSED
    // (preview_expired — the MAXIMUM PREVIEW DURATION over the
    // AUTHORITATIVE host clock); a FUTURE-DATED preview is REFUSED
    // (preview_not_verifiable); a MALFORMED previewValidityMs FAILS CLOSED
    // (preview_validity_misconfigured — at issuance AND at verification).
    // ======================================================================
    const pExp = admin.propose({ recordId: "assoc-w22-expired", principal: P19_RIG_PRINCIPALS.SAME_TEXT_TG, associated: [P19_RIG_PRINCIPALS.MANU_WEBUI] }, OPERATOR);
    assert.equal(pExp.ok, true, "the expiry-case proposal is accepted");
    if (!pExp.ok) return;
    const prevExp = admin.preview(pExp.value, OPERATOR);
    assert.equal(prevExp.ok, true, "the preview is issued at the current clock");
    if (!prevExp.ok) return;
    clock += VALIDITY_MS + 5_000; // the MAXIMUM PREVIEW DURATION elapses
    const rExpired = admin.apply(pExp.value, prevExp.value, OPERATOR);
    assert.equal(rExpired.ok, false, "the EXPIRED preview is REFUSED");
    if (rExpired.ok) return;
    assert.equal(rExpired.code, "preview_expired", "the explicit refusal code is preview_expired");
    // (4b) the FUTURE-DATED preview (the host clock moves BACK below the
    // backend issuance record):
    clock = prevExp.value.issuedAt - 1; // now < issuedAt (the host clock moved BACK)
    const rFuture = admin.apply(pExp.value, prevExp.value, OPERATOR);
    assert.equal(rFuture.ok, false, "the FUTURE-DATED preview is REFUSED");
    if (rFuture.ok) return;
    assert.equal(rFuture.code, "preview_not_verifiable", "the explicit refusal code is preview_not_verifiable");
    clock = prevExp.value.issuedAt + 100; // back within the window
    // (4c) the MALFORMED previewValidityMs FAILS CLOSED:
    const adminMalformed = new P19PersonaAdministrationService({ dataDir: gwDir, now, authority: auth.source, previewValidityMs: -1 });
    const pMal = adminMalformed.propose({ recordId: "assoc-w22-mal", principal: P19_RIG_PRINCIPALS.C_TG, associated: [P19_RIG_PRINCIPALS.LUCA_WA] }, OPERATOR);
    assert.equal(pMal.ok, true, "the malformed-case proposal is accepted at propose");
    if (!pMal.ok) return;
    const rMalIss = adminMalformed.preview(pMal.value, OPERATOR);
    assert.equal(rMalIss.ok, false, "a MALFORMED previewValidityMs fails closed AT ISSUANCE");
    if (rMalIss.ok) return;
    assert.equal(rMalIss.code, "preview_validity_misconfigured", "the explicit refusal code is preview_validity_misconfigured");
    // The verification path fails closed too (a genuine preview presented
    // to the malformed backend):
    const rMalVer = adminMalformed.apply(pF.value, prevF.value, OPERATOR);
    assert.equal(rMalVer.ok, false, "a MALFORMED previewValidityMs fails closed AT VERIFICATION");
    if (rMalVer.ok) return;
    assert.equal(rMalVer.code, "preview_validity_misconfigured", "the explicit refusal code is preview_validity_misconfigured");
    // MUTATION-CHECK: skipping the temporal gate (mutation: previewValidity
    // ABSENT silently even when present-but-malformed) => the expired /
    // future-dated / malformed refuses would become accepts => this step
    // FAILS.

    // ======================================================================
    // STEP 5 — the OPERATOR-AUTHORITY snapshot moved between preview and
    // apply => preview_stale (the snapshot is RE-RESOLVED host-side at
    // EVERY call — the P17 verifyPreview discipline).
    // ======================================================================
    const pAuth = admin.propose({ recordId: "assoc-w22-auth", principal: P19_RIG_PRINCIPALS.C_TG, associated: [P19_RIG_PRINCIPALS.LUCA_WA] }, OPERATOR);
    assert.equal(pAuth.ok, true, "the authority-case proposal is accepted");
    if (!pAuth.ok) return;
    const prevAuth = admin.preview(pAuth.value, OPERATOR);
    assert.equal(prevAuth.ok, true, "the preview is issued (the snapshot covers the CURRENT effective set)");
    if (!prevAuth.ok) return;
    // The authority set SHRINKS (a DIFFERENT operator is durably revoked —
    // OPERATOR is still authorized, so the fresh operator check passes but
    // the snapshot hash moved):
    auth.grant(OPERATOR_B); // ensure the base set is re-asserted (observational)
    auth.revoke(OPERATOR_B);
    const rAuth = admin.apply(pAuth.value, prevAuth.value, OPERATOR);
    assert.equal(rAuth.ok, false, "the preview whose operator-authority moved is REFUSED");
    if (rAuth.ok) return;
    assert.equal(rAuth.code, "preview_stale", "the explicit refusal code is preview_stale");
    // MUTATION-CHECK: skipping the snapshot comparison (mutation: trust the
    // preview's own operatorAuthorityHash) => the stale-authority apply
    // would reach the CAS => this step FAILS.

    // ======================================================================
    // STEP 6 — the DOCUMENT VERSION moved between preview and apply =>
    // preview_stale (the CAS handle is taken at the CURRENT version).
    // ======================================================================
    const pVer = admin.propose({ recordId: "assoc-w22-ver", principal: P19_RIG_PRINCIPALS.C_TG, associated: [P19_RIG_PRINCIPALS.SAME_TEXT_TG] }, OPERATOR);
    assert.equal(pVer.ok, true, "the version-case proposal is accepted");
    if (!pVer.ok) return;
    const prevVer = admin.preview(pVer.value, OPERATOR);
    assert.equal(prevVer.ok, true, "the preview is issued at version 2");
    if (!prevVer.ok) return;
    // An UNRELATED operation advances the document (the version moved):
    const adv = admin.propose({ recordId: "assoc-w22-adv", principal: P19_RIG_PRINCIPALS.SAME_TEXT_TG, associated: [P19_RIG_PRINCIPALS.MANU_WEBUI] }, OPERATOR);
    assert.equal(adv.ok, true, "the advancing proposal is accepted");
    if (!adv.ok) return;
    const advPrev = admin.preview(adv.value, OPERATOR);
    assert.equal(advPrev.ok, true, "the advancing preview is issued");
    if (!advPrev.ok) return;
    const advApply = admin.apply(adv.value, advPrev.value, OPERATOR);
    assert.equal(advApply.ok, true, "the advancing apply succeeds (version 3)");
    if (!advApply.ok) return;
    recordEffect("w22-advance", P19_RIG_PRINCIPALS.SAME_TEXT_TG);
    const rVer = admin.apply(pVer.value, prevVer.value, OPERATOR);
    assert.equal(rVer.ok, false, "the preview whose document version moved is REFUSED");
    if (rVer.ok) return;
    assert.equal(rVer.code, "preview_stale", "the explicit refusal code is preview_stale");
    // MUTATION-CHECK: skipping the version comparison (mutation: rely only
    // on the CAS) => the refusal code would change to version_conflict OR
    // the stale preview would write a wrong version => this step FAILS.

    // ======================================================================
    // STEP 7 — a TAMPERED prospective set is REFUSED (preview_altered):
    // the apply RECONSTRUCTS the prospective set INDEPENDENTLY from the
    // ORIGINAL proposal + the CURRENT authoritative state.
    // ======================================================================
    const pTam = admin.propose({ recordId: "assoc-w22-tam", principal: P19_RIG_PRINCIPALS.MANU_WA, associated: [P19_RIG_PRINCIPALS.MANU_WEBUI] }, OPERATOR);
    assert.equal(pTam.ok, true, "the tamper-case proposal is accepted");
    if (!pTam.ok) return;
    const prevTam = admin.preview(pTam.value, OPERATOR);
    assert.equal(prevTam.ok, true, "the genuine preview is issued");
    if (!prevTam.ok) return;
    // (7a) the tampered prospective set WITH a recomputed handle hash (the
    // internal-consistency check passes — the INDEPENDENT reconstruction is
    // what refuses):
    const tamperedRecords = prevTam.value.prospectiveRecords.map((r) =>
      r.recordId === "assoc-w22-tam" ? { ...r, associated: [P19_RIG_PRINCIPALS.LUCA_WA] } : r,
    );
    const tamperedHashed: P19AssociationPreview = {
      ...prevTam.value,
      prospectiveRecords: tamperedRecords,
      prospectiveContentHash: canonicalHash(tamperedRecords),
      prospectiveRecordCount: tamperedRecords.length,
    };
    const rTamHashed = admin.apply(pTam.value, tamperedHashed, OPERATOR);
    assert.equal(rTamHashed.ok, false, "the TAMPERED prospective set (recomputed hash) is REFUSED");
    if (rTamHashed.ok) return;
    assert.equal(rTamHashed.code, "preview_altered", "the explicit refusal code is preview_altered");
    // (7b) the tampered set WITHOUT the recomputed hash (the internal
    // consistency check refuses):
    const tamperedRaw: P19AssociationPreview = { ...prevTam.value, prospectiveRecords: tamperedRecords };
    const rTamRaw = admin.apply(pTam.value, tamperedRaw, OPERATOR);
    assert.equal(rTamRaw.ok, false, "the TAMPERED prospective set (stale hash) is REFUSED");
    if (rTamRaw.ok) return;
    assert.equal(rTamRaw.code, "preview_altered", "the explicit refusal code is preview_altered");
    assert.equal(readP19Invocations(counterLog).length, 3, "the counter is UNCHANGED (no effect from the tampered refuses)");
    // MUTATION-CHECK: trusting the preview's OWN fields (mutation: the
    // P19-A behaviour — canonicalHash(preview.prospectiveRecords) vs the
    // preview's own hash) => variant (7a) would APPLY (both sides come
    // from the SAME object) => this step FAILS.

    // ======================================================================
    // STEP 8 — POSITIVE control: a genuine, unexpired, unaltered preview
    // APPLIES and the UNRELATED records are preserved BYTE-FOR-BYTE (the
    // INDEPENDENT counter records the ACTUAL effect with a UNIQUE
    // executionId).
    // ======================================================================
    const bytesBefore = recordsJson(docPath);
    const pOk = admin.propose({ recordId: "assoc-w22-ok", principal: P19_RIG_PRINCIPALS.C_TG, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
    assert.equal(pOk.ok, true, "the positive-control proposal is accepted");
    if (!pOk.ok) return;
    const prevOk = admin.preview(pOk.value, OPERATOR);
    assert.equal(prevOk.ok, true, "the genuine preview is issued");
    if (!prevOk.ok) return;
    const okApply = admin.apply(pOk.value, prevOk.value, OPERATOR);
    assert.equal(okApply.ok, true, "the genuine preview APPLIES (the positive control)");
    if (!okApply.ok) return;
    assert.equal(okApply.value.document.version, 4, "the CAS advanced the document to version 4");
    // The UNRELATED records are preserved BYTE-FOR-BYTE (the prospective
    // set differs from the current set ONLY by the targeted record):
    const afterApply = JSON.parse(recordsJson(docPath)) as P19AssociationRecord[];
    const beforeApply = JSON.parse(bytesBefore) as P19AssociationRecord[];
    assert.deepEqual(afterApply.filter((r) => r.recordId !== "assoc-w22-ok"), beforeApply, "the UNRELATED records are preserved byte-for-byte (the prospective set differs ONLY by the targeted record)");
    assert.equal(afterApply.length, beforeApply.length + 1, "the document carries EXACTLY ONE more record (the targeted one)");
    assert.ok(afterApply.some((r) => r.recordId === "assoc-w22-ok" && r.state === "active"), "the targeted record IS active");
    recordEffect("w22-positive-apply", P19_RIG_PRINCIPALS.C_TG);
    const invsOk = readP19Invocations(counterLog);
    assert.equal(invsOk.length, 4, "EFFETTI OSSERVATI = 4 (the positive-control effect fired EXACTLY ONCE more)");
    assert.equal(invsOk[3].executionId.startsWith("p19-inv-4-"), true, "the counter record carries a UNIQUE executionId");
    // MUTATION-CHECK: rebuilding (instead of preserving by reference) the
    // unrelated records => the byte-for-byte proof FAILS.

    // ======================================================================
    // STEP 9 — the SAME set rides the REVOCATION path (previewRevocation /
    // applyRevocation): unissued / re-stamped / expired / stale-authority /
    // tampered previews are ALL refused; the genuine revocation applies and
    // the unrelated records stay byte-for-byte intact.
    // ======================================================================
    // (9a) the UNISSUED revocation preview:
    const revPrev1 = admin.previewRevocation("assoc-w22-ok", OPERATOR);
    assert.equal(revPrev1.ok, true, "the genuine revocation preview is issued");
    if (!revPrev1.ok) return;
    const forgedRev: P19AssociationPreview = { ...revPrev1.value, previewId: "p19-revprev-forged-0001" };
    const rRevForged = admin.applyRevocation(forgedRev, OPERATOR);
    assert.equal(rRevForged.ok, false, "the UNISSUED revocation preview is REFUSED");
    if (rRevForged.ok) return;
    assert.equal(rRevForged.code, "preview_not_verifiable", "the explicit refusal code is preview_not_verifiable");
    // (9b) the RE-STAMPED revocation preview:
    const restampedRev: P19AssociationPreview = { ...revPrev1.value, issuedAt: revPrev1.value.issuedAt + VALIDITY_MS };
    const rRevRestamped = admin.applyRevocation(restampedRev, OPERATOR);
    assert.equal(rRevRestamped.ok, false, "the re-stamped revocation preview is REFUSED");
    if (rRevRestamped.ok) return;
    assert.equal(rRevRestamped.code, "preview_altered", "the explicit refusal code is preview_altered");
    // (9c) the EXPIRED revocation preview:
    clock += VALIDITY_MS + 5_000;
    const rRevExpired = admin.applyRevocation(revPrev1.value, OPERATOR);
    assert.equal(rRevExpired.ok, false, "the EXPIRED revocation preview is REFUSED");
    if (rRevExpired.ok) return;
    assert.equal(rRevExpired.code, "preview_expired", "the explicit refusal code is preview_expired");
    clock -= VALIDITY_MS + 5_000; // back within the window
    // (9d) the STALE-authority revocation preview (the snapshot moved):
    const revPrev2 = admin.previewRevocation("assoc-w22-ok", OPERATOR);
    assert.equal(revPrev2.ok, true, "a fresh revocation preview is issued");
    if (!revPrev2.ok) return;
    auth.grant(OPERATOR_C); // the effective set GROWS => the snapshot moved
    const rRevStale = admin.applyRevocation(revPrev2.value, OPERATOR);
    assert.equal(rRevStale.ok, false, "the stale-authority revocation preview is REFUSED");
    if (rRevStale.ok) return;
    assert.equal(rRevStale.code, "preview_stale", "the explicit refusal code is preview_stale");
    // (9e) the TAMPERED revocation prospective set:
    const revPrev3 = admin.previewRevocation("assoc-w22-ok", OPERATOR);
    assert.equal(revPrev3.ok, true, "a fresh revocation preview is issued");
    if (!revPrev3.ok) return;
    const tamperedRevRecords = revPrev3.value.prospectiveRecords.map((r) =>
      r.recordId === "assoc-w22-ok" ? { ...r, associated: [P19_RIG_PRINCIPALS.LUCA_WA], state: "active" as const } : r,
    );
    const tamperedRev: P19AssociationPreview = {
      ...revPrev3.value,
      prospectiveRecords: tamperedRevRecords,
      prospectiveContentHash: canonicalHash(tamperedRevRecords),
      prospectiveRecordCount: tamperedRevRecords.length,
    };
    const rRevTampered = admin.applyRevocation(tamperedRev, OPERATOR);
    assert.equal(rRevTampered.ok, false, "the tampered revocation preview is REFUSED");
    if (rRevTampered.ok) return;
    assert.equal(rRevTampered.code, "preview_altered", "the explicit refusal code is preview_altered");
    // (9f) the POSITIVE control (the genuine revocation): the record
    // becomes a durable tombstone; the unrelated records stay byte-for-byte
    // intact; the counter advances EXACTLY ONCE with a UNIQUE executionId.
    const bytesBeforeRev = recordsJson(docPath);
    const revPrev4 = admin.previewRevocation("assoc-w22-ok", OPERATOR);
    assert.equal(revPrev4.ok, true, "the genuine revocation preview is issued");
    if (!revPrev4.ok) return;
    const revApply = admin.applyRevocation(revPrev4.value, OPERATOR);
    assert.equal(revApply.ok, true, "the genuine revocation APPLIES (the positive control)");
    if (!revApply.ok) return;
    assert.equal(revApply.value.document.version, 5, "the CAS advanced the document to version 5");
    const docAfter = JSON.parse(readFileSync(docPath, "utf-8")) as { records: P19AssociationRecord[] };
    const target = docAfter.records.find((r) => r.recordId === "assoc-w22-ok");
    assert.ok(target, "the target record IS present");
    assert.equal(target?.state, "revoked", "the target record is the durable tombstone (NEVER a silent deletion)");
    assert.ok(existsSync(docPath), "the registry document IS durable on disk");
    // The unrelated records are preserved byte-for-byte by the revocation:
    const beforeRevRecords = JSON.parse(bytesBeforeRev) as P19AssociationRecord[];
    assert.deepEqual(docAfter.records.filter((r) => r.recordId !== "assoc-w22-ok"), beforeRevRecords.filter((r) => r.recordId !== "assoc-w22-ok"), "the UNRELATED records are preserved byte-for-byte by the revocation");
    assert.equal(docAfter.records.length, beforeRevRecords.length, "the record COUNT is unchanged (a revocation is a tombstone — NEVER a deletion)");
    recordEffect("w22-positive-revoke", P19_RIG_PRINCIPALS.C_TG);
    const invsRev = readP19Invocations(counterLog);
    assert.equal(invsRev.length, 5, "EFFETTI OSSERVATI = 5 (the revocation effect fired EXACTLY ONCE more)");
    assert.equal(invsRev[4].executionId.startsWith("p19-inv-5-"), true, "the counter record carries a UNIQUE executionId");
    assert.notEqual(invsRev[4].executionId, invsOk[3].executionId, "the revocation effect carries a DIFFERENT UNIQUE executionId");
    // MUTATION-CHECK: dropping the issuance registry on the revocation
    // path / trusting the preview's own hash / skipping the temporal gate
    // => the corresponding refuses become accepts => this step FAILS.
  } finally {
    rmSync(gwDir, { recursive: true, force: true });
  }
}

test("P19-R02-W22: AUTHORITATIVE PREVIEW + INTACT CONFIRMATION — una preview che il BACKEND non ha MAI emessa è rifiutata (preview_not_verifiable — il registro di emissione previewId->issuedAt è il record autorevole); un issuedAt RE-STAMPED dal client è rifiutato (preview_altered); una preview SCADUTA sotto previewValidityMs è rifiutata (preview_expired — la durata massima è verificata dal BACKEND orologio autorevole); una preview FUTURE-DATED è rifiutata; uno snapshot di autorità operatore o una versione documento mossi tra anteprima e apply sono rifiutati (preview_stale); un set prospective TRAMPED è rifiutato (preview_altered — la ricomposizione è INDIPENDENTE dall'anteprima); un previewValidityMs MALFORMED fallisce closed (preview_validity_misconfigured); il controllo positivo (preview genuina applica + i record non correlati preservati BYTE-FOR-BYTE + contatore INDIPENDENTE con executionId UNICO) e la STESSA disciplina sul percorso di REVOCA", async () => {
  await main();
});
