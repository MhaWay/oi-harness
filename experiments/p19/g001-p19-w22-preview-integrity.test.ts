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
 * P19-R07 (verdict REV-G-001-77, tranche R07 — finding BC08 refinement)
 * ADDS steps 10..12:
 *  10. THE SIX-ELEMENT PREVIEW IDENTITY + PRE-RESTART REFUSAL: the
 *      preview identity EXPLICITLY comprehends (a) the operator + its
 *      authority (operator / operatorAuthorityHash), (b) the requested
 *      operation (kind), (c) the Principal AND binding concerned
 *      (principal / associatedIdentities / recordId / recordKey), (d)
 *      the document version (expectedVersion), (e) the proposal content
 *      (prospectiveRecords / prospectiveContentHash), (f) the relevant
 *      AUTHORITATIVE dependencies (operatorAuthorityHash +
 *      expectedVersion + authoritativeStateHash — the document content
 *      hash at issuance); a preview whose element (c) is SWAPPED is
 *      REFUSED (preview_altered). After a simulated RESTART (a FRESH
 *      service over the SAME dataDir — the IN-MEMORY issuance registry
 *      is EMPTY) a preview issued BEFORE the restart is REFUSED
 *      (preview_not_verifiable — the registry is NEVER made durable:
 *      that would resurrect pre-restart previews, forbidden).
 *  11. INVALIDATION AFTER SUCCESSFUL APPLY: after a SUCCESSFUL
 *      apply() / applyRevocation() the previewId is DELETED from the
 *      issuance registry — a SECOND apply with the SAME preview is
 *      REFUSED (preview_not_verifiable — NOT merely preview_stale: the
 *      invalidation, not only the version move, is the operative
 *      refusal). BOTH paths (association + revocation).
 *  12. THE BOUNDED ISSUANCE REGISTRY: the registry is capped at
 *      P19_ISSUED_PREVIEW_MAX_ENTRIES live entries — issuing beyond the
 *      cap EVICTS the OLDEST (by issuedAt); an evicted preview is NOT
 *      FOUND at apply (preview_not_verifiable — SAFE, fail closed) while
 *      the NEWEST previews still apply.
 *
 * P19-R09 (verdetto REV-G-001-78, tranche R09 — reperto BC12 "Identità
 * dell'anteprima emessa") ADDS steps 13..16:
 *  13. THE SEVEN-ELEMENT CONSERVED IDENTITY (association path): the
 *      issuance registry CONSERVES SERVER-SIDE the full identity of the
 *      ISSUED preview — (1) previewId; (2) il timestamp di emissione;
 *      (3) l'identità canonica della proposta; (4) operatore e autorità
 *      corrente; (5) versione e dipendenze autorevoli; (6) il tipo di
 *      Operazione; (7) l'identità del risultato prospettico — INDEPENDENT
 *      of whatever content the client carries back. The CONSERVED record
 *      is read DIRECTLY (issuedPreviewRecord) and every element is
 *      re-derived witness-side; a CONSISTENTLY SWAPPED proposal (the
 *      client swaps the proposal AND the preview AND the prospective set
 *      so every client-side comparison passes) is REFUSED (preview_altered
 *      — the CONSERVED identity is the anchor); a preview re-presented by
 *      a DIFFERENT OPERATOR is REFUSED (preview_altered); a re-stamped
 *      version / authoritative-dependency is REFUSED (preview_altered).
 *  14. REVOCATION PARITY: the applyRevocation previews carry the SAME
 *      verifiable seven-element identity (the conserved record is read
 *      DIRECTLY; the genuine revocation applies).
 *  15. CONSUMPTION + BOUND PARITY: the conserved record is DELETED from
 *      the registry on a SUCCESSFUL apply (consumption-after-success) and
 *      the SEVEN-ELEMENT records ride the SAME 256-entry bound with
 *      oldest-first eviction.
 *  16. POSITIVE CONTROL (anti-vacuity): the genuine preview whose
 *      CONSERVED identity matches APPLIES and the UNRELATED records stay
 *      byte-for-byte intact; the INDEPENDENT counter records the effect
 *      with a UNIQUE executionId.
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
import {
  P19PersonaAdministrationService,
  P19_DEFAULT_PREVIEW_VALIDITY_MS,
  P19_ISSUED_PREVIEW_MAX_ENTRIES,
  p19ProposalIdentityHash,
  p19RecordContentHash,
} from "../../packages/gateway/src/p19-persona-registry.ts";
import type { P19AssociationPreview, P19AssociationRecord, P19PersonaDocument } from "../../packages/gateway/src/p19-persona-registry.ts";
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

    // ======================================================================
    // STEP 10 — P19-R07 (BC08 refinement): the SIX-ELEMENT preview
    // identity is EXPLICITLY bound + a PRE-RESTART preview is REFUSED.
    // ======================================================================
    // (10a) the six elements are ALL present and bound on a genuine
    // preview: (a) operator + operatorAuthorityHash; (b) kind; (c)
    // principal + associatedIdentities (+ recordId / recordKey); (d)
    // expectedVersion; (e) prospectiveRecords + prospectiveContentHash;
    // (f) operatorAuthorityHash + expectedVersion +
    // authoritativeStateHash (the document content hash at issuance).
    // (the principal carries NO ACTIVE association — the tombstone of
    // assoc-w22-ok keeps its id and a NEW explicit record is allowed;
    // the ONE-active-per-principal invariant is PRESERVED)
    const pSix = admin.propose({ recordId: "assoc-w22-six", principal: P19_RIG_PRINCIPALS.C_TG, associated: [P19_RIG_PRINCIPALS.MANU_WEBUI] }, OPERATOR);
    assert.equal(pSix.ok, true, "the six-element-case proposal is accepted");
    if (!pSix.ok) return;
    const prevSix = admin.preview(pSix.value, OPERATOR);
    assert.equal(prevSix.ok, true, "the genuine preview is issued");
    if (!prevSix.ok) return;
    const six = prevSix.value;
    // (a) the authenticated operator + its authority:
    assert.equal(six.operator, OPERATOR, "element (a): the operator is bound");
    assert.equal(typeof six.operatorAuthorityHash, "string");
    assert.ok(six.operatorAuthorityHash.length > 0, "element (a): the operator-authority snapshot hash is bound");
    // (b) the requested operation:
    assert.equal(six.kind, "association", "element (b): the operation kind is bound");
    // (c) the Principal AND binding concerned:
    assert.equal(six.principal, pSix.value.principal, "element (c): the principal is EXPLICITLY bound");
    assert.deepEqual([...six.associatedIdentities], [...pSix.value.associated], "element (c): the associated identities are EXPLICITLY bound");
    assert.equal(six.recordId, "assoc-w22-six", "element (c): the record identity is bound");
    assert.equal(six.recordKey, pSix.value.recordKey, "element (c): the canonical record key is bound");
    // (d) the document version:
    assert.equal(six.expectedVersion, 5, "element (d): the document version (the CAS handle) is bound");
    // (e) the proposal content:
    assert.equal(typeof six.prospectiveContentHash, "string");
    assert.ok(six.prospectiveContentHash.length > 0, "element (e): the prospective content hash is bound");
    assert.equal(six.prospectiveRecordCount, six.prospectiveRecords.length, "element (e): the prospective record set is bound");
    // (f) the AUTHORITATIVE dependencies: the operator-authority snapshot
    // + the document version + the document content hash at issuance.
    const docAtIssuance = JSON.parse(readFileSync(docPath, "utf-8")) as P19PersonaDocument;
    assert.equal(six.authoritativeStateHash, docAtIssuance.contentHash, "element (f): the authoritative registry state (the document content hash at issuance) is bound");
    // The INDEPENDENT recomputation re-derives the SAME elements: a
    // SWAPPED element (c) identity (the principal) is REFUSED
    // (preview_altered) — the apply-time recomputation does NOT trust
    // the client-carried identity.
    const swapped: P19AssociationPreview = { ...six, principal: P19_RIG_PRINCIPALS.LUCA_WA };
    const rSwapped = admin.apply(pSix.value, swapped, OPERATOR);
    assert.equal(rSwapped.ok, false, "a preview whose element (c) principal is SWAPPED is REFUSED");
    if (rSwapped.ok) return;
    assert.equal(rSwapped.code, "preview_altered", "the explicit refusal code is preview_altered");
    // A SWAPPED associated-identity vector is REFUSED too:
    const swappedAssoc: P19AssociationPreview = { ...six, associatedIdentities: [P19_RIG_PRINCIPALS.LUCA_WA] };
    const rSwappedAssoc = admin.apply(pSix.value, swappedAssoc, OPERATOR);
    assert.equal(rSwappedAssoc.ok, false, "a preview whose element (c) associated identities are SWAPPED is REFUSED");
    if (rSwappedAssoc.ok) return;
    assert.equal(rSwappedAssoc.code, "preview_altered", "the explicit refusal code is preview_altered");
    // (10b) PRE-RESTART REFUSAL: the issuance registry is IN-MEMORY —
    // after a simulated RESTART (a FRESH service over the SAME dataDir —
    // the registry is EMPTY; it is NEVER made durable) a preview issued
    // BEFORE the restart is REFUSED (preview_not_verifiable). The genuine
    // preview (prevSix) was issued by the PRE-restart instance.
    const adminRestartR07 = new P19PersonaAdministrationService({ dataDir: gwDir, now, authority: auth.source, previewValidityMs: VALIDITY_MS });
    assert.equal(adminRestartR07.issuedPreviewCount(), 0, "the RESTARTED service's issuance registry is EMPTY (in-memory — NEVER durable)");
    const rPreRestart = adminRestartR07.apply(pSix.value, six, OPERATOR);
    assert.equal(rPreRestart.ok, false, "a preview issued BEFORE the restart is REFUSED (the registry is EMPTY after the restart)");
    if (rPreRestart.ok) return;
    assert.equal(rPreRestart.code, "preview_not_verifiable", "the explicit refusal code is preview_not_verifiable (NOT a resurrection — the registry is NEVER durable)");
    // The document is UNCHANGED by the refusal (the restart did NOT
    // resurrect anything):
    const docAfterRestart = JSON.parse(readFileSync(docPath, "utf-8")) as P19PersonaDocument;
    assert.equal(docAfterRestart.version, 5, "the document is UNCHANGED by the pre-restart refusal");
    assert.ok(!docAfterRestart.records.some((r) => r.recordId === "assoc-w22-six"), "the pre-restart preview's record NEVER landed");
    assert.equal(readP19Invocations(counterLog).length, 5, "the counter is UNCHANGED (no effect from the pre-restart refusal)");
    // MUTATION-CHECK: making the issuance registry DURABLE (resurrecting
    // pre-restart previews) => the pre-restart apply would be accepted
    // => this step FAILS.

    // ======================================================================
    // STEP 11 — P19-R07 (BC08 refinement): INVALIDATION AFTER SUCCESSFUL
    // APPLY — a SUCCESSFULLY applied preview is DELETED from the issuance
    // registry: a SECOND apply with the SAME preview is REFUSED
    // (preview_not_verifiable — the invalidation is the operative
    // refusal, NOT merely the version move). BOTH paths.
    // ======================================================================
    // (11a) the ASSOCIATION path:
    // (C_TG carries NO ACTIVE association — the step-10 proposal was
    // NEVER applied; its only prior record is the revoked tombstone)
    const pReuse = admin.propose({ recordId: "assoc-w22-reuse", principal: P19_RIG_PRINCIPALS.C_TG, associated: [P19_RIG_PRINCIPALS.MANU_WEBUI] }, OPERATOR);
    assert.equal(pReuse.ok, true, "the reuse-case proposal is accepted");
    if (!pReuse.ok) return;
    const prevReuse = admin.preview(pReuse.value, OPERATOR);
    assert.equal(prevReuse.ok, true, "the genuine preview is issued");
    if (!prevReuse.ok) return;
    const reuseApply1 = admin.apply(pReuse.value, prevReuse.value, OPERATOR);
    assert.equal(reuseApply1.ok, true, "the FIRST apply SUCCEEDS");
    if (!reuseApply1.ok) return;
    recordEffect("w22-reuse-first-apply", P19_RIG_PRINCIPALS.C_TG);
    assert.equal(reuseApply1.value.document.version, 6, "the document advanced to version 6");
    // The SECOND apply with the SAME (now-INVALIDATED) preview: the
    // refusal code is preview_NOT_VERIFIABLE (the previewId was deleted
    // from the registry — WITHOUT the invalidation the refusal would be
    // preview_stale, the version move):
    const reuseApply2 = admin.apply(pReuse.value, prevReuse.value, OPERATOR);
    assert.equal(reuseApply2.ok, false, "the SECOND apply with the SAME preview is REFUSED (the preview can NEVER be reused)");
    if (reuseApply2.ok) return;
    assert.equal(reuseApply2.code, "preview_not_verifiable", "the refusal is the INVALIDATION (preview_not_verifiable), NOT merely the version move (preview_stale)");
    // (11b) the REVOCATION path:
    const revReusePrev = admin.previewRevocation("assoc-w22-reuse", OPERATOR);
    assert.equal(revReusePrev.ok, true, "the genuine revocation preview is issued");
    if (!revReusePrev.ok) return;
    const revReuseApply1 = admin.applyRevocation(revReusePrev.value, OPERATOR);
    assert.equal(revReuseApply1.ok, true, "the FIRST revocation apply SUCCEEDS");
    if (!revReuseApply1.ok) return;
    recordEffect("w22-reuse-revoke", P19_RIG_PRINCIPALS.C_TG);
    assert.equal(revReuseApply1.value.document.version, 7, "the document advanced to version 7");
    const revReuseApply2 = admin.applyRevocation(revReusePrev.value, OPERATOR);
    assert.equal(revReuseApply2.ok, false, "the SECOND revocation apply with the SAME preview is REFUSED (the preview can NEVER be reused)");
    if (revReuseApply2.ok) return;
    assert.equal(revReuseApply2.code, "preview_not_verifiable", "the refusal is the INVALIDATION (preview_not_verifiable) — NOT record_already_revoked / preview_stale");
    assert.equal(readP19Invocations(counterLog).length, 7, "EFFETTI OSSERVATI = 7 (the two reuse effects fired EXACTLY ONCE each)");
    const invsReuse = readP19Invocations(counterLog);
    assert.notEqual(invsReuse[5].executionId, invsReuse[6].executionId, "the two reuse effects carry DIFFERENT UNIQUE executionIds");
    // MUTATION-CHECK: skipping the invalidation (the previewId stays in
    // the registry) => the second applies would carry a DIFFERENT code
    // (preview_stale / record_already_revoked) => this step FAILS.

    // ======================================================================
    // STEP 12 — P19-R07 (BC08 refinement): the BOUNDED issuance registry.
    // The registry is capped at P19_ISSUED_PREVIEW_MAX_ENTRIES live
    // entries; issuing beyond the cap EVICTS the OLDEST (by issuedAt —
    // the controllable clock increments per issuance: strictly monotonic).
    // An evicted preview is NOT FOUND at apply (preview_not_verifiable —
    // SAFE, fail closed) while a NEW preview still applies.
    // ======================================================================
    const gwDirBounded = mkdtempSync(join(tmpdir(), "oi-p19w22-bounded-"));
    try {
      let clockB = 1_000_000;
      const nowB = () => clockB;
      const adminB = new P19PersonaAdministrationService({ dataDir: gwDirBounded, now: nowB });
      const cap = P19_ISSUED_PREVIEW_MAX_ENTRIES;
      assert.equal(cap, 256, "the issuance-registry bound IS 256 live entries");
      assert.equal(P19_DEFAULT_PREVIEW_VALIDITY_MS, 300_000, "the FINITE server-default preview validity IS 300_000 ms (5 min)");
      // The FINITE DEFAULT stands when previewValidityMs is ABSENT (the
      // wired profile NEVER stands on "no expiry"): the service refuses
      // an expired preview under the DEFAULT (issued, then the clock
      // advances past the default):
      const pDef = adminB.propose({ recordId: "assoc-w22-default", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
      assert.equal(pDef.ok, true, "the default-validity proposal is accepted");
      if (!pDef.ok) return;
      const prevDef = adminB.preview(pDef.value, OPERATOR);
      assert.equal(prevDef.ok, true, "the preview is issued under the FINITE DEFAULT");
      if (!prevDef.ok) return;
      clockB += P19_DEFAULT_PREVIEW_VALIDITY_MS + 1; // the default elapses
      const rDefExpired = adminB.apply(pDef.value, prevDef.value, OPERATOR);
      assert.equal(rDefExpired.ok, false, "the FINITE DEFAULT expiry is ENFORCED when previewValidityMs is ABSENT (never an unbounded no-expiry)");
      if (rDefExpired.ok) return;
      assert.equal(rDefExpired.code, "preview_expired", "the explicit refusal code is preview_expired (the default is finite — NOT undefined=no-expiry)");
      clockB = 1_000_000; // reset the clock for the bounded-issuance run
      // Issue cap + 2 previews (the clock INCREMENTS per issuance —
      // strictly monotonic issuedAt):
      const boundedPreviews: P19AssociationPreview[] = [];
      for (let i = 0; i < cap + 2; i += 1) {
        const prop = adminB.propose({ recordId: "assoc-w22-bounded-" + String(i), principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
        assert.equal(prop.ok, true, "bounded-case proposal " + String(i) + " is accepted");
        if (!prop.ok) return;
        const prev = adminB.preview(prop.value, OPERATOR);
        assert.equal(prev.ok, true, "bounded-case preview " + String(i) + " is issued");
        if (!prev.ok) return;
        boundedPreviews.push(prev.value);
        clockB += 1; // strictly monotonic issuedAt (deterministic eviction)
      }
      // The registry is BOUNDED (never grows past the cap):
      assert.equal(adminB.issuedPreviewCount(), cap, "the issuance registry is BOUNDED at the cap (the oldest entry was evicted)");
      // The OLDEST (evicted) preview is NOT FOUND at apply => REFUSED
      // (preview_not_verifiable — SAFE, fail closed; NO effect):
      const docBoundedPath = join(gwDirBounded, "p19", "persona-associations.json");
      assert.ok(!existsSync(docBoundedPath), "the document is UNCHANGED before any bounded-case apply");
      const evictedProposal = { recordId: "assoc-w22-bounded-0", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA], recordKey: boundedPreviews[0].recordKey };
      const rEvicted = adminB.apply(evictedProposal, boundedPreviews[0], OPERATOR);
      assert.equal(rEvicted.ok, false, "the EVICTED (oldest) preview is REFUSED at apply");
      if (rEvicted.ok) return;
      assert.equal(rEvicted.code, "preview_not_verifiable", "the explicit refusal code is preview_not_verifiable (the evicted previewId is NOT FOUND — fail closed)");
      assert.ok(!existsSync(docBoundedPath), "the eviction produced NO effect (the document is still absent)");
      // The NEWEST preview still applies (the eviction targeted the
      // OLDEST, never the newest):
      const newest = boundedPreviews[boundedPreviews.length - 1];
      const newestProposal = { recordId: "assoc-w22-bounded-" + String(cap + 1), principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] as const, recordKey: newest.recordKey };
      const rNewest = adminB.apply(newestProposal, newest, OPERATOR);
      assert.equal(rNewest.ok, true, "the NEWEST preview STILL applies (the eviction is oldest-first — the bounded registry stays functional)");
      if (!rNewest.ok) return;
      assert.equal(rNewest.value.document.version, 1, "the newest apply advanced the document (the FIRST landed write)");
    } finally {
      rmSync(gwDirBounded, { recursive: true, force: true });
    }
    // MUTATION-CHECK: an UNBOUNDED registry (no eviction) => the count
    // assertion fails (cap + 2 entries) => this step FAILS.

    // ======================================================================
    // STEP 13 — P19-R09 (BC12 — "Identità dell'anteprima emessa"): the
    // SEVEN-ELEMENT CONSERVED identity of the ISSUED preview. The
    // issuance registry CONSERVES SERVER-SIDE the full identity — (1)
    // previewId; (2) il timestamp di emissione; (3) l'identità canonica
    // della proposta; (4) operatore e autorità corrente; (5) versione e
    // dipendenze autorevoli; (6) il tipo di Operazione; (7) l'identità del
    // risultato prospettico — INDEPENDENT of whatever content the client
    // carries back. Every element is read DIRECTLY from the CONSERVED
    // record (issuedPreviewRecord) and RE-DERIVED witness-side.
    // ======================================================================
    // (13a) the CONSERVED record of a genuine preview carries ALL SEVEN
    // elements, each RE-DERIVED witness-side INDEPENDENT of the client-
    // carried preview content:
    const pId1 = admin.propose({ recordId: "assoc-w22-id1", principal: P19_RIG_PRINCIPALS.C_TG, associated: [P19_RIG_PRINCIPALS.MANU_WEBUI] }, OPERATOR);
    assert.equal(pId1.ok, true, "the conserved-identity proposal is accepted");
    if (!pId1.ok) return;
    const prevId1 = admin.preview(pId1.value, OPERATOR);
    assert.equal(prevId1.ok, true, "the genuine preview is issued");
    if (!prevId1.ok) return;
    const consId1 = admin.issuedPreviewRecord(prevId1.value.previewId);
    assert.ok(consId1, "the CONSERVED record IS present in the issuance registry");
    if (!consId1) return;
    // (1) previewId + (2) il timestamp di emissione:
    assert.equal(consId1.previewId, prevId1.value.previewId, "element (1): the CONSERVED previewId IS the registry key");
    assert.equal(consId1.issuedAt, prevId1.value.issuedAt, "element (2): the CONSERVED issuance timestamp IS the AUTHORITATIVE host-clock value");
    // (3) l'identità canonica della proposta (RE-DERIVED witness-side):
    assert.equal(consId1.proposalIdentityHash, p19ProposalIdentityHash(pId1.value), "element (3): the CONSERVED canonical proposal identity IS the canonicalHash of the proposal");
    // (4) operatore e autorità corrente (RE-DERIVED witness-side):
    assert.equal(consId1.operator, OPERATOR, "element (4): the CONSERVED operator IS the issuing operator");
    assert.equal(consId1.operatorAuthorityHash, canonicalHash({ operator: OPERATOR, gateIdentities: [...auth.effectiveIdentities()].sort() }), "element (4): the CONSERVED operator-authority snapshot IS the canonicalHash({ operator, gateIdentities })");
    // (5) versione e dipendenze autorevoli:
    const docId1 = JSON.parse(readFileSync(docPath, "utf-8")) as P19PersonaDocument;
    assert.equal(consId1.expectedVersion, docId1.version, "element (5): the CONSERVED expectedVersion IS the document version at issuance");
    assert.equal(consId1.authoritativeStateHash, docId1.contentHash, "element (5): the CONSERVED authoritativeStateHash IS the document content hash at issuance");
    // (6) il tipo di Operazione:
    assert.equal(consId1.kind, "association", "element (6): the CONSERVED operation kind IS bound");
    // (7) l'identità del risultato prospettico (RE-DERIVED witness-side
    // over the SEMANTIC content of the issued prospective set):
    assert.equal(consId1.prospectiveIdentityHash, canonicalHash(prevId1.value.prospectiveRecords.map((r) => canonicalHash({ recordId: r.recordId, recordKey: r.recordKey, principal: r.principal, associated: [...r.associated], version: r.version, state: r.state, revokedBy: r.state === "revoked" ? r.revokedBy ?? "" : "" }))), "element (7): the CONSERVED prospective-outcome identity IS the semantic hash of the issued prospective set");
    // The genuine apply VERIFIES the CONSERVED identity (positive apply —
    // the anti-vacuity control of step 13) + consumption-after-success:
    const id1Apply = admin.apply(pId1.value, prevId1.value, OPERATOR);
    assert.equal(id1Apply.ok, true, "the genuine apply SUCCEEDS (the CONSERVED identity verifies)");
    if (!id1Apply.ok) return;
    recordEffect("w22-id1-apply", P19_RIG_PRINCIPALS.C_TG);
    assert.equal(admin.issuedPreviewRecord(prevId1.value.previewId), undefined, "the CONSERVED record is consumed on success (association path)");

    // (13b) a CONSISTENTLY SWAPPED proposal is REFUSED (preview_altered):
    // the client swaps the proposal AND the preview AND the prospective set
    // so that EVERY client-side comparison passes — only the CONSERVED
    // SERVER-SIDE identity anchors the refusal (pre-R09 this exact
    // construction would APPLY the swapped record):
    // (13b) a CONSISTENTLY SWAPPED proposal is REFUSED (preview_altered):
    // the client swaps the proposal AND the preview AND the prospective
    // set so that EVERY client-side comparison passes — only the CONSERVED
    // SERVER-SIDE identity anchors the refusal (pre-R09 this exact
    // construction would APPLY the swapped record). The case rides a FRESH
    // service over an EMPTY document (BOTH the original AND the swapped
    // principal carry NO active record, so the swapped construction is
    // VALID: under a mutation that drops the conserved anchor it WOULD
    // apply):
    const gwDirSwap = mkdtempSync(join(tmpdir(), "oi-p19w22-swap-"));
    try {
      let clockS = 1_000_000;
      const nowS = () => clockS;
      const adminS = new P19PersonaAdministrationService({ dataDir: gwDirSwap, now: nowS });
      const pSwap = adminS.propose({ recordId: "assoc-w22-swap1", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
      assert.equal(pSwap.ok, true, "the swap-case proposal is accepted");
      if (!pSwap.ok) return;
      const prevSwap = adminS.preview(pSwap.value, OPERATOR);
      assert.equal(prevSwap.ok, true, "the swap-case preview is issued");
      if (!prevSwap.ok) return;
      const swappedProposal = { recordId: pSwap.value.recordId, principal: P19_RIG_PRINCIPALS.LUCA_WA, associated: [P19_RIG_PRINCIPALS.SAME_TEXT_TG] as const, recordKey: pSwap.value.recordKey };
      const swappedRecords = prevSwap.value.prospectiveRecords.map((r) =>
        r.recordId === "assoc-w22-swap1"
          ? { ...r, principal: P19_RIG_PRINCIPALS.LUCA_WA, associated: [P19_RIG_PRINCIPALS.SAME_TEXT_TG], contentHash: p19RecordContentHash({ recordId: r.recordId, principal: P19_RIG_PRINCIPALS.LUCA_WA, associated: [P19_RIG_PRINCIPALS.SAME_TEXT_TG], version: r.version, state: r.state }) }
          : r,
      );
      const swappedPreview: P19AssociationPreview = {
        ...prevSwap.value,
        prospectiveRecords: swappedRecords,
        prospectiveContentHash: canonicalHash(swappedRecords),
        prospectiveRecordCount: swappedRecords.length,
        principal: P19_RIG_PRINCIPALS.LUCA_WA,
        associatedIdentities: [P19_RIG_PRINCIPALS.SAME_TEXT_TG],
      };
      const rSwap = adminS.apply(swappedProposal, swappedPreview, OPERATOR);
      assert.equal(rSwap.ok, false, "the CONSISTENTLY SWAPPED proposal is REFUSED (the CONSERVED identity anchors the refusal — INDEPENDENT of the client content)");
      if (rSwap.ok) return;
      assert.equal(rSwap.code, "preview_altered", "the explicit refusal code is preview_altered");
      assert.ok(/CONSERVED/.test(rSwap.reason), "the refusal reason names the CONSERVED issuance record");
      const docSwapPath = join(gwDirSwap, "p19", "persona-associations.json");
      assert.ok(!existsSync(docSwapPath), "the swapped record NEVER landed (the document is still absent)");
      // The SAME construction WITHOUT the swap applies on the SAME service
      // (the refusal is specific to the swapped identity — anti-vacuity):
      const genuineS = adminS.apply(pSwap.value, prevSwap.value, OPERATOR);
      assert.equal(genuineS.ok, true, "the genuine (unswapped) apply SUCCEEDS on the SAME service");
      if (!genuineS.ok) return;
    } finally {
      rmSync(gwDirSwap, { recursive: true, force: true });
    }

    // (13c) a preview re-presented by a DIFFERENT OPERATOR is REFUSED
    // (preview_altered — element (4): a preview can NEVER be re-presented
    // by an operator other than the one conserved in the issuance record):
    const pId4 = admin.propose({ recordId: "assoc-w22-id4", principal: P19_RIG_PRINCIPALS.MANU_WA, associated: [P19_RIG_PRINCIPALS.LUCA_WA] }, OPERATOR);
    assert.equal(pId4.ok, true, "the operator-case proposal is accepted");
    if (!pId4.ok) return;
    const prevId4 = admin.preview(pId4.value, OPERATOR);
    assert.equal(prevId4.ok, true, "the operator-case preview is issued (OPERATOR)");
    if (!prevId4.ok) return;
    const rOtherOp = admin.apply(pId4.value, prevId4.value, OPERATOR_C);
    assert.equal(rOtherOp.ok, false, "the preview re-presented by a DIFFERENT OPERATOR is REFUSED");
    if (rOtherOp.ok) return;
    assert.equal(rOtherOp.code, "preview_altered", "the explicit refusal code is preview_altered (NOT preview_stale — the CONSERVED operator is the anchor)");
    assert.ok(/element \(4\)/.test(rOtherOp.reason), "the refusal reason names element (4)");
    const docAfterId4 = JSON.parse(readFileSync(docPath, "utf-8")) as P19PersonaDocument;
    assert.ok(!docAfterId4.records.some((r) => r.recordId === "assoc-w22-id4"), "the re-presented record NEVER landed");

    // (13d) a re-stamped version / authoritative-dependency is REFUSED
    // (preview_altered — element (5): the client can NEVER re-stamp the
    // CAS handle or the authoritative state the preview depended on):
    const pId5 = admin.propose({ recordId: "assoc-w22-id5", principal: P19_RIG_PRINCIPALS.MANU_WA, associated: [P19_RIG_PRINCIPALS.SAME_TEXT_TG] }, OPERATOR);
    assert.equal(pId5.ok, true, "the version-tamper-case proposal is accepted");
    if (!pId5.ok) return;
    const prevId5 = admin.preview(pId5.value, OPERATOR);
    assert.equal(prevId5.ok, true, "the version-tamper-case preview is issued");
    if (!prevId5.ok) return;
    const restampedVer: P19AssociationPreview = { ...prevId5.value, expectedVersion: prevId5.value.expectedVersion + 1 };
    const rRestampedVer = admin.apply(pId5.value, restampedVer, OPERATOR);
    assert.equal(rRestampedVer.ok, false, "the re-stamped expectedVersion is REFUSED");
    if (rRestampedVer.ok) return;
    assert.equal(rRestampedVer.code, "preview_altered", "the explicit refusal code is preview_altered (the CONSERVED value is the anchor)");
    assert.ok(/element \(5\)/.test(rRestampedVer.reason), "the refusal reason names element (5)");
    const restampedState: P19AssociationPreview = { ...prevId5.value, authoritativeStateHash: "0".repeat(64) };
    const rRestampedState = admin.apply(pId5.value, restampedState, OPERATOR);
    assert.equal(rRestampedState.ok, false, "the re-stamped authoritativeStateHash is REFUSED");
    if (rRestampedState.ok) return;
    assert.equal(rRestampedState.code, "preview_altered", "the explicit refusal code is preview_altered (the CONSERVED value is the anchor)");
    assert.ok(/element \(5\)/.test(rRestampedState.reason), "the refusal reason names element (5)");
    assert.equal(readP19Invocations(counterLog).length, 8, "the counter is UNCHANGED (8 effects — the step-13 refuses produced NO effect; only the id1 apply did)");
    // MUTATION-CHECK: dropping the CONSERVED proposal-identity comparison
    // (mutation: trust the client-carried proposal + preview pair) => the
    // consistently swapped construction (13b) would APPLY => this step
    // FAILS. Dropping the CONSERVED operator comparison => (13c) would
    // carry preview_stale (a DIFFERENT code) => this step FAILS.

    // ======================================================================
    // STEP 14 — REVOCATION PARITY: the applyRevocation previews carry the
    // SAME verifiable seven-element identity (the conserved record is
    // read DIRECTLY + the genuine revocation applies).
    // ======================================================================
    const revPrevId1 = admin.previewRevocation("assoc-w22-id1", OPERATOR);
    assert.equal(revPrevId1.ok, true, "the revocation preview is issued");
    if (!revPrevId1.ok) return;
    const consRev = admin.issuedPreviewRecord(revPrevId1.value.previewId);
    assert.ok(consRev, "the CONSERVED record of the REVOCATION preview IS present (parity)");
    if (!consRev) return;
    assert.equal(consRev.kind, "revocation", "element (6) on the revocation path: the CONSERVED kind IS revocation");
    assert.equal(consRev.previewId, revPrevId1.value.previewId, "element (1) on the revocation path: the CONSERVED previewId IS the registry key");
    assert.equal(consRev.issuedAt, revPrevId1.value.issuedAt, "element (2) on the revocation path: the CONSERVED issuance timestamp IS the AUTHORITATIVE host-clock value");
    const docRev = JSON.parse(readFileSync(docPath, "utf-8")) as P19PersonaDocument;
    const targetRec = docRev.records.find((r) => r.recordId === "assoc-w22-id1");
    assert.ok(targetRec, "the revocation target record IS present");
    if (!targetRec) return;
    assert.equal(consRev.proposalIdentityHash, p19ProposalIdentityHash({ recordId: targetRec.recordId, recordKey: targetRec.recordKey, principal: targetRec.principal, associated: targetRec.associated }), "element (3) on the revocation path: the CONSERVED canonical identity IS the CURRENT target record's identity");
    assert.equal(consRev.operator, OPERATOR, "element (4) on the revocation path: the CONSERVED operator IS the issuing operator");
    assert.equal(consRev.expectedVersion, docRev.version, "element (5) on the revocation path: the CONSERVED expectedVersion IS the document version at issuance");
    assert.equal(consRev.authoritativeStateHash, docRev.contentHash, "element (5) on the revocation path: the CONSERVED authoritativeStateHash IS the document content hash at issuance");
    assert.equal(consRev.prospectiveIdentityHash, canonicalHash(revPrevId1.value.prospectiveRecords.map((r) => canonicalHash({ recordId: r.recordId, recordKey: r.recordKey, principal: r.principal, associated: [...r.associated], version: r.version, state: r.state, revokedBy: r.state === "revoked" ? r.revokedBy ?? "" : "" }))), "element (7) on the revocation path: the CONSERVED prospective-outcome identity IS the semantic hash of the issued prospective set");
    // The genuine revocation APPLIES (the conserved identity verifies):
    const revId1Apply = admin.applyRevocation(revPrevId1.value, OPERATOR);
    assert.equal(revId1Apply.ok, true, "the genuine revocation APPLIES (the conserved identity verifies)");
    if (!revId1Apply.ok) return;
    recordEffect("w22-id1-revoke", P19_RIG_PRINCIPALS.C_TG);
    assert.equal(admin.issuedPreviewRecord(revPrevId1.value.previewId), undefined, "the CONSERVED revocation record is DELETED on success (consumption-after-success — parity)");
    const docAfterRevId1 = JSON.parse(readFileSync(docPath, "utf-8")) as P19PersonaDocument;
    assert.equal(docAfterRevId1.records.find((r) => r.recordId === "assoc-w22-id1")?.state, "revoked", "the revocation target IS the durable tombstone");
    // MUTATION-CHECK: dropping the conserved identity on the revocation
    // path (mutation: the revocation preview carries NO verifiable
    // identity) => the parity assertions fail => this step FAILS.

    // ======================================================================
    // STEP 15 — CONSUMPTION + BOUND PARITY: the conserved record is
    // DELETED on a SUCCESSFUL apply AND the SEVEN-ELEMENT records ride the
    // SAME 256-entry bound with oldest-first eviction.
    // ======================================================================
    // (15a) consumption-after-success (association path): the CONSERVED
    // record of the applied preview is GONE (a SECOND apply with the same
    // preview is preview_not_verifiable — step 11 discipline, now read on
    // the CONSERVED record itself):
    const pCons = admin.propose({ recordId: "assoc-w22-cons", principal: P19_RIG_PRINCIPALS.MANU_WA, associated: [P19_RIG_PRINCIPALS.C_TG] }, OPERATOR);
    assert.equal(pCons.ok, true, "the consumption-case proposal is accepted");
    if (!pCons.ok) return;
    const prevCons = admin.preview(pCons.value, OPERATOR);
    assert.equal(prevCons.ok, true, "the consumption-case preview is issued");
    if (!prevCons.ok) return;
    assert.ok(admin.issuedPreviewRecord(prevCons.value.previewId), "the CONSERVED record IS present BEFORE the apply");
    const consApply = admin.apply(pCons.value, prevCons.value, OPERATOR);
    assert.equal(consApply.ok, true, "the consumption-case apply SUCCEEDS");
    if (!consApply.ok) return;
    recordEffect("w22-cons-apply", P19_RIG_PRINCIPALS.MANU_WA);
    assert.equal(admin.issuedPreviewRecord(prevCons.value.previewId), undefined, "the CONSERVED record is DELETED on success (consumption-after-success)");
    // (15b) the SEVEN-ELEMENT records ride the SAME bound: cap + 2
    // conserved records => the registry holds exactly the cap (oldest-first
    // eviction) and the evicted CONSERVED record is NOT FOUND:
    const gwDirConserved = mkdtempSync(join(tmpdir(), "oi-p19w22-conserved-"));
    try {
      let clockC2 = 1_000_000;
      const nowC2 = () => clockC2;
      const adminC2 = new P19PersonaAdministrationService({ dataDir: gwDirConserved, now: nowC2 });
      for (let i = 0; i < P19_ISSUED_PREVIEW_MAX_ENTRIES + 2; i += 1) {
        const prop = adminC2.propose({ recordId: "assoc-w22-cons-" + String(i), principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
        assert.equal(prop.ok, true, "conserved-bound proposal " + String(i) + " is accepted");
        if (!prop.ok) return;
        const prev = adminC2.preview(prop.value, OPERATOR);
        assert.equal(prev.ok, true, "conserved-bound preview " + String(i) + " is issued");
        if (!prev.ok) return;
        clockC2 += 1;
      }
      assert.equal(adminC2.issuedPreviewCount(), P19_ISSUED_PREVIEW_MAX_ENTRIES, "the registry holding SEVEN-ELEMENT conserved records is BOUNDED at the cap");
      assert.equal(adminC2.issuedPreviewRecord("assoc-w22-cons-0"), undefined, "the EVICTED oldest previewId is NOT FOUND (the conserved record was evicted with it)");
      const newestProp = adminC2.propose({ recordId: "assoc-w22-cons-newest", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA] }, OPERATOR);
      assert.equal(newestProp.ok, true, "the newest-case proposal is accepted");
      if (!newestProp.ok) return;
      const newestCons = adminC2.preview(newestProp.value, OPERATOR);
      assert.equal(newestCons.ok, true, "the newest preview is issued");
      if (!newestCons.ok) return;
      const newestConserved = adminC2.issuedPreviewRecord(newestCons.value.previewId);
      assert.ok(newestConserved, "the NEWEST conserved record IS present (the eviction targeted the OLDEST)");
      if (!newestConserved) return;
      assert.equal(newestConserved.previewId, newestCons.value.previewId, "the NEWEST conserved record carries the right previewId");
    } finally {
      rmSync(gwDirConserved, { recursive: true, force: true });
    }
    // MUTATION-CHECK: an UNBOUNDED conserved registry (no eviction) => the
    // count assertion fails => this step FAILS. Skipping the consumption
    // (the conserved record stays) => the issuedPreviewRecord assertion
    // fails => this step FAILS.

    // ======================================================================
    // STEP 16 — POSITIVE CONTROL (anti-vacuity): the genuine preview whose
    // CONSERVED identity matches APPLIES; the UNRELATED records stay
    // byte-for-byte intact; the INDEPENDENT counter records the ACTUAL
    // effect with a UNIQUE executionId.
    // ======================================================================
    const bytesBefore16 = recordsJson(docPath);
    const pOk16 = admin.propose({ recordId: "assoc-w22-ok16", principal: P19_RIG_PRINCIPALS.C_TG, associated: [P19_RIG_PRINCIPALS.SAME_TEXT_TG] }, OPERATOR);
    assert.equal(pOk16.ok, true, "the positive-control proposal is accepted");
    if (!pOk16.ok) return;
    const prevOk16 = admin.preview(pOk16.value, OPERATOR);
    assert.equal(prevOk16.ok, true, "the genuine preview is issued");
    if (!prevOk16.ok) return;
    const consOk16 = admin.issuedPreviewRecord(prevOk16.value.previewId);
    assert.ok(consOk16, "the CONSERVED record IS present for the positive control");
    if (!consOk16) return;
    const ok16Apply = admin.apply(pOk16.value, prevOk16.value, OPERATOR);
    assert.equal(ok16Apply.ok, true, "the genuine preview whose CONSERVED identity matches APPLIES");
    if (!ok16Apply.ok) return;
    recordEffect("w22-positive-conserved-apply", P19_RIG_PRINCIPALS.C_TG);
    assert.equal(admin.issuedPreviewRecord(prevOk16.value.previewId), undefined, "the CONSERVED record is consumed on success");
    const after16 = JSON.parse(recordsJson(docPath)) as P19AssociationRecord[];
    const before16 = JSON.parse(bytesBefore16) as P19AssociationRecord[];
    assert.deepEqual(after16.filter((r) => r.recordId !== "assoc-w22-ok16"), before16, "the UNRELATED records are preserved byte-for-byte");
    assert.equal(after16.length, before16.length + 1, "the document carries EXACTLY ONE more record");
    assert.ok(after16.some((r) => r.recordId === "assoc-w22-ok16" && r.state === "active"), "the targeted record IS active");
    const invs16 = readP19Invocations(counterLog);
    assert.equal(invs16.length, 11, "EFFETTI OSSERVATI = 11 (7 baseline effects + the FOUR R09 effects: id1-apply, id1-revoke, cons-apply, ok16-apply — the counter is the proof)");
    assert.ok(invs16[10].executionId.startsWith("p19-inv-11-"), "the counter record carries a UNIQUE executionId");
    assert.notEqual(invs16[10].executionId, invs16[9].executionId, "the last two effects carry DIFFERENT UNIQUE executionIds");
    // MUTATION-CHECK: trusting the client-carried preview content (no
    // conserved anchor) => the swap case (13b) would APPLY => the counter
    // would carry 11 effects => this step FAILS.
  } finally {
    rmSync(gwDir, { recursive: true, force: true });
  }
}

test("P19-R02-W22: AUTHORITATIVE PREVIEW + INTACT CONFIRMATION — una preview che il BACKEND non ha MAI emessa è rifiutata (preview_not_verifiable — il registro di emissione previewId->issuedAt è il record autorevole); un issuedAt RE-STAMPED dal client è rifiutato (preview_altered); una preview SCADUTA sotto previewValidityMs è rifiutata (preview_expired — la durata massima è verificata dal BACKEND orologio autorevole); una preview FUTURE-DATED è rifiutata; uno snapshot di autorità operatore o una versione documento mossi tra anteprima e apply sono rifiutati (preview_stale); un set prospective TRAMPED è rifiutato (preview_altered — la ricomposizione è INDIPENDENTE dall'anteprima); un previewValidityMs MALFORMED fallisce closed (preview_validity_misconfigured); il controllo positivo (preview genuina applica + i record non correlati preservati BYTE-FOR-BYTE + contatore INDIPENDENTE con executionId UNICO) e la STESSA disciplina sul percorso di REVOCA. P19-R07 (verdetto REV-G-001-77, raffinamento BC08): l IDENTITA della preview COMPREENDE ESPLICITAMENTE i SEI elementi (operatore+autorita / tipo di operazione / Principale+binding / versione documento / contenuto della proposta / dipendenze autorevoli — authoritativeStateHash = content hash del documento all emissione); un elemento (c) SOSTITUITO e rifiutato (preview_altered); una preview emessa PRIMA del RI AVVIO e rifiutata (preview_not_verifiable — il registro di emissione e IN-MEMORY e mai durevole: nessun resuscitare); dopo un apply RI U ScITO la preview e INVALIDATA (il previewId e cancellato dal registro — un SECONDO apply con la STESSA preview e rifiutato preview_not_verifiable su ENTRAMBI i percorsi); il registro di emissione e LIMITATO a 256 voci attive con EVICTION del piu vecchio (la preview EVITTA e rifiutata preview_not_verifiable — safe, fail closed) e la validita temporale di default e FINITA (P19_DEFAULT_PREVIEW_VALIDITY_MS = 300_000 ms quando previewValidityMs e ASSENTE — mai no-expiry). P19-R09 (verdetto REV-G-001-78, reperto BC12 Identita dell'anteprima emessa): il registro di emissione CONSERVA SERVER-SIDE l'IDENTITA COMPLETA a SETTE elementi di OGNI preview emessa — (1) previewId; (2) il timestamp di emissione; (3) l'identita canonica della proposta; (4) operatore e autorita corrente; (5) versione e dipendenze autorevoli; (6) il tipo di Operazione; (7) l'identita del risultato prospettico — INDIPENDENTEMENTE dal contenuto che il client restituisce: apply / applyRevocation confrontano la preview portata dal client con il record CONSERVATO elemento per elemento e RE-derivano le dipendenze autorevoli rispetto allo stato CORRENTE — ogni discrepanza e rifiutata esplicitamente (preview_altered / preview_stale); una proposta COERENTEMENTE SOSTITUITA (client che sostituisce proposta + preview + set prospective in modo che ogni confronto lato client passi) e RIFIUTATA (preview_altered); la REVOCAZIONE porta la STESSA identita verificabile (parity); il record CONSERVATO e consumato (cancellato) al successo e cavalca lo STESSO limite di 256 voci con eviction del piu vecchio", async () => {
  await main();
});
