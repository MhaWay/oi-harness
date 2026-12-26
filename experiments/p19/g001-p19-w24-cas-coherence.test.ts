/**
 * G001-P19-R04 (REV-G-001-76 authorized rework, finding BC10 — P1) —
 * W24: CAS COHERENCE of the persona-association store — the version
 * check of applyIfVersion() is ALWAYS against the CURRENT persisted
 * state (a FRESH disk re-read through the shared #readDisk()
 * discipline), NEVER against a stale in-memory cache.
 *
 * THE PROOFS (positive AND negative — each capable of failing):
 *   (a) STALE within a process: the apply at version N succeeds (v ->
 *       N+1); a SECOND applyIfVersion(N, ...) on the SAME instance is
 *       REFUSED with the explicit code "version_conflict" (the in-
 *       process atomicity: the synchronous check+write boundary — Node
 *       single-threaded).
 *   (b) CROSS-INSTANCE coherence (the KEY case): instance B is
 *       constructed FIRST (its cache loads version N); instance A then
 *       applies a write (the file -> version N+1); B calls
 *       applyIfVersion(N, ...) and MUST be refused with
 *       "version_conflict" because the FRESH re-read observes A's
 *       write. WITHOUT the fix, B would use its STALE cached v=N, the
 *       check would pass, and B would OVERWRITE A — the LOST UPDATE.
 *       The witness proves the lost update does NOT happen: after B's
 *       refusal the document (re-read through the LIVE reader — a
 *       FRESH full load — AND from the raw disk bytes) is STILL at
 *       version N+1 with A's records intact (B's write never landed).
 *   (c) POSITIVE control (anti-vacuity): a FRESH administration service
 *       over the up-to-date dataDir applies a NEW association through
 *       the FULL chain (proposta -> anteprima -> apply CAS) and the
 *       document advances correctly (the witness can fail in the
 *       negative direction AND the positive direction — never vacuous).
 *   (d) CORRUPT-store handling PRESERVED (fail closed): a store whose
 *       file is corrupt returns store_corrupt from applyIfVersion (a
 *       corrupt store NEVER silently allows a write); a file corrupted
 *       EXTERNALLY after construction is ALSO discovered at the FRESH
 *       re-read (store_corrupt — never a silent allow).
 *
 * P19-R07 (verdetto REV-G-001-77, tranche R07 — RAFFINAMENTO BC10):
 *   (e) CONCURRENZA REVOCA vs NUOVA ASSOCIAZIONE: due writer
 *       concorrenti sullo STESSO dataDir — uno REVOCA il record,
 *       l'altro tenta di RI-ASSOCIARE (ristabilire) lo STESSO record
 *       REVOCATO partendo da uno snapshot STALE. Il tombstone DEVE
 *       SOPRAVVIVERE: la scrittura concorrente stale è RIFIUTATA
 *       (version_conflict — il fresh re-read osserva la revoca) e il
 *       documento riflette il VINCENTE con il tombstone INTATTO (una
 *       scrittura concorrente NON PUO' restore accidentalmente un link
 *       revocato).
 *   (f) the SAME coherence at the ADMINISTRATION level: instance A
 *       tiene una preview di NUOVA ASSOCIAZIONE presa alla versione N;
 *       instance B revoca il record (la versione avanza); apply di A e
 *       RIFIUTATA (la revoca concorrente è onorata — il fresh CAS
 *       re-read rifiuta la scrittura stale con version_conflict quando
 *       la cache in-memory è stantia) e il documento riflette il
 *       vincente (il tombstone survives); una
 *       NUOVA esplicita ri-associazione (a NEW host-assigned record id —
 *       la tombstone mantiene il suo id) applica DOPO e la condivisione
 *       voluta e ripristinata SENZA resuscitare il tombstone.
 *
 * INDEPENDENT INVOCATION COUNTER: a UNIQUE executionId per ACTUAL write
 * attempt (the rig's append-only counter primitive — the FILE COUNT is
 * NEVER the proof; the refusal codes + the document bytes are).
 *
 * MUTATION CHECK (performed on the delivery): reverting the fresh
 * re-read (applyIfVersion back to the cached read) => case (b) FAILS
 * (the lost update lands: B's refusal becomes an APPLY and the
 * document carries B's records); restoring the fix => W24 passes.
 *
 * REUSE: the EXISTING load discipline (#readDisk shared by #load and
 * applyIfVersion), canonicalHash, deriveBindingKey, atomicWrite — NO
 * new database, NO new dependencies. Node --experimental-strip-types:
 * NO enums, NO namespaces, NO constructor parameter properties.
 * OFFLINE: synthetic identities; NO real communication.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  P19PersonaAssociationStore,
  P19PersonaAdministrationService,
  P19_ASSOC_NAMESPACE,
  P19_RECORD_ADAPTER_INSTANCE_ID,
  p19RecordContentHash,
  p19LiveDocumentReader,
} from "../../packages/gateway/src/p19-persona-registry.ts";
import type { P19AssociationRecord, P19PersonaDocument } from "../../packages/gateway/src/p19-persona-registry.ts";
import { deriveBindingKey } from "../../packages/gateway/src/ordis-pairing.ts";
import {
  applyP19Association,
  appendP19Invocation,
  readP19Invocations,
  P19_RIG_PRINCIPALS,
} from "./p19-rig.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

/** Build ONE VALID record (the SAME discipline the administration
 *  surface uses: the canonical key is DERIVED — the caller NEVER chooses
 *  it; the credential-free content hash covers the semantic payload). */
function makeRecord(recordId: string, principal: string, associated: readonly string[], version = 1): P19AssociationRecord {
  const key = deriveBindingKey(P19_ASSOC_NAMESPACE, P19_RECORD_ADAPTER_INSTANCE_ID, recordId);
  return {
    recordId,
    recordKey: key.canonical,
    principal,
    associated: [...associated],
    version,
    state: "active",
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    contentHash: p19RecordContentHash({ recordId, principal, associated: [...associated], version, state: "active" }),
  };
}

async function main() {
  // The manifest round-trip check (the suite IS registered).
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p19-w24-cas-coherence"), "the suite IS registered in the manifest");

  const gwDir = mkdtempSync(join(tmpdir(), "oi-p19w24-"));
  // The INDEPENDENT append-only invocation counter (a UNIQUE executionId
  // per ACTUAL write attempt — the rig primitive; the file count is
  // NEVER the proof).
  const counterLog = join(gwDir, "w24-invocations.jsonl");
  mkdirSync(join(gwDir, "a"), { recursive: true });
  mkdirSync(join(gwDir, "b"), { recursive: true });
  mkdirSync(join(gwDir, "c"), { recursive: true });
  mkdirSync(join(gwDir, "d"), { recursive: true });
  mkdirSync(join(gwDir, "f"), { recursive: true });
  mkdirSync(join(gwDir, "g"), { recursive: true });
  const recordAttempt = (label: string, principalId: string): void => {
    appendP19Invocation(counterLog, { tool: "p19-cas-attempt", label, principalId, now: () => Date.now() });
  };

  try {
    // ====================================================================
    // (a) STALE within a process: the FIRST apply at version 0 succeeds
    // (v -> 1); the SECOND applyIfVersion(0, ...) on the SAME instance is
    // REFUSED (version_conflict).
    // ====================================================================
    const dirA = join(gwDir, "a");
    const storeA = new P19PersonaAssociationStore({ dataDir: dirA });
    assert.equal(storeA.loadState(), "absent", "the fresh store over an empty dataDir is ABSENT");
    const recsA1 = [makeRecord("assoc-w24-a1", P19_RIG_PRINCIPALS.MANU_WEBUI, [P19_RIG_PRINCIPALS.MANU_WA])];
    recordAttempt("w24-a-first-apply", P19_RIG_PRINCIPALS.MANU_WEBUI);
    const aFirst = storeA.applyIfVersion(0, recsA1, "op-a");
    assert.equal(aFirst.applied, true, "the FIRST apply at version 0 SUCCEEDS");
    if (!aFirst.applied) return;
    assert.equal(aFirst.document.version, 1, "the CAS advanced the document to version 1");
    // The SECOND apply at the SAME (now stale) expected version:
    recordAttempt("w24-a-stale-apply", P19_RIG_PRINCIPALS.MANU_WEBUI);
    const aStale = storeA.applyIfVersion(0, recsA1, "op-a");
    assert.equal(aStale.applied, false, "the SECOND apply at the stale version is REFUSED");
    if (aStale.applied) return;
    assert.equal(aStale.code, "version_conflict", "the explicit refusal code is version_conflict");
    // The document is UNCHANGED by the refusal (still version 1 with
    // the FIRST write's records):
    const docA = JSON.parse(readFileSync(join(dirA, "p19", "persona-associations.json"), "utf-8")) as P19PersonaDocument;
    assert.equal(docA.version, 1, "the refusal did NOT advance the document");
    assert.equal(docA.records.length, 1, "the refusal did NOT alter the record set");

    // ====================================================================
    // (b) CROSS-INSTANCE coherence (the KEY case — the lost update MUST
    // NOT happen). B is constructed FIRST (its cache loads version N=1);
    // A applies a write (the file -> version 2); B's applyIfVersion(1,
    // ...) is REFUSED because the FRESH re-read observes A's write.
    // ====================================================================
    const dirB = join(gwDir, "b");
    const seed = new P19PersonaAssociationStore({ dataDir: dirB });
    const seedRecs = [makeRecord("assoc-w24-seed", P19_RIG_PRINCIPALS.MANU_WEBUI, [P19_RIG_PRINCIPALS.MANU_WA])];
    const seeded = seed.applyIfVersion(0, seedRecs, "op-seed");
    assert.equal(seeded.applied, true, "the seed write landed (the file is at version N=1)");
    if (!seeded.applied) return;
    // Instance B constructed FIRST — its cache loads version N=1:
    const storeB = new P19PersonaAssociationStore({ dataDir: dirB });
    assert.equal(storeB.loadState(), "ok", "instance B loaded the store");
    assert.equal(storeB.read().version, 1, "instance B's CACHED document is at version N=1");
    // Instance A (a SEPARATE instance over the SAME dataDir) applies a
    // write at version N=1 => the file advances to version 2 with A's
    // records:
    const storeA2 = new P19PersonaAssociationStore({ dataDir: dirB });
    const recsA2 = [
      makeRecord("assoc-w24-a-write", P19_RIG_PRINCIPALS.MANU_WEBUI, [P19_RIG_PRINCIPALS.MANU_WA]),
      makeRecord("assoc-w24-a-write-2", P19_RIG_PRINCIPALS.LUCA_WA, [P19_RIG_PRINCIPALS.C_TG]),
    ];
    recordAttempt("w24-b-instance-a-write", P19_RIG_PRINCIPALS.MANU_WEBUI);
    const aWrite = storeA2.applyIfVersion(1, recsA2, "op-a");
    assert.equal(aWrite.applied, true, "instance A's write SUCCEEDS (the file -> version 2)");
    if (!aWrite.applied) return;
    assert.equal(aWrite.document.version, 2, "instance A's write advanced the document to version 2");
    // B's cache is STILL stale (version 1) — the cache was NOT refreshed
    // behind A's back:
    assert.equal(storeB.read().version, 1, "instance B's cache is STILL stale at version N=1 (the defect precondition)");
    // B calls applyIfVersion at its STALE cached version N=1 => the
    // FRESH re-read observes A's write (version 2) => REFUSED:
    const recsB = [makeRecord("assoc-w24-b-write", P19_RIG_PRINCIPALS.STRANIERO_WA, [P19_RIG_PRINCIPALS.SAME_TEXT_TG])];
    recordAttempt("w24-b-instance-b-stale-write", P19_RIG_PRINCIPALS.STRANIERO_WA);
    const bWrite = storeB.applyIfVersion(1, recsB, "op-b");
    assert.equal(bWrite.applied, false, "the stale instance B is REFUSED (the FRESH re-read observes A's write — WITHOUT the fix B would OVERWRITE A: the LOST UPDATE)");
    if (bWrite.applied) return;
    assert.equal(bWrite.code, "version_conflict", "the explicit refusal code is version_conflict");
    // THE LOST UPDATE NEVER LANDED: the LIVE reader (a FRESH full load —
    // the SAME discipline the governed dispatch uses) observes version 2
    // with A's records INTACT (B's write never landed):
    const liveDoc = p19LiveDocumentReader(dirB)();
    assert.equal(liveDoc.version, 2, "the document is STILL at version N+1=2 (A's write stands)");
    assert.deepEqual(
      liveDoc.records.map((r) => r.recordId).sort(),
      ["assoc-w24-a-write", "assoc-w24-a-write-2"].sort(),
      "A's records are INTACT (B's write never landed — NO lost update)",
    );
    assert.equal(liveDoc.updatedBy, "op-a", "the document is attributed to A (B NEVER wrote)");
    // The RAW disk bytes corroborate (the LIVE reader is NOT the only
    // proof):
    const diskDoc = JSON.parse(readFileSync(join(dirB, "p19", "persona-associations.json"), "utf-8")) as P19PersonaDocument;
    assert.equal(diskDoc.version, 2, "the disk bytes are STILL at version 2");
    assert.deepEqual(diskDoc.records.map((r) => r.recordId).sort(), ["assoc-w24-a-write", "assoc-w24-a-write-2"].sort(), "the disk bytes carry A's records (B's write never landed)");
    // MUTATION-CHECK: reverting the fresh re-read (the cached read
    // again) => B's stale check PASSES => B APPLIES => the lost update
    // lands => THIS STEP FAILS (bWrite.applied === true AND the document
    // would carry B's records).

    // ====================================================================
    // (c) POSITIVE control (anti-vacuity): a FRESH administration
    // service over an up-to-date dataDir applies a NEW association
    // through the FULL chain (proposta -> anteprima -> apply CAS) and
    // the document advances correctly.
    // ====================================================================
    const dirC = join(gwDir, "c");
    const adminC = new P19PersonaAdministrationService({ dataDir: dirC });
    recordAttempt("w24-c-positive-apply", P19_RIG_PRINCIPALS.MANU_WEBUI);
    const cApply = applyP19Association(
      adminC,
      "assoc-w24-c",
      P19_RIG_PRINCIPALS.MANU_WEBUI,
      [P19_RIG_PRINCIPALS.MANU_WA],
      "op-c",
    );
    assert.equal(cApply.ok, true, "the fresh preview+apply on the up-to-date version SUCCEEDS (the positive control)");
    if (!cApply.ok) return;
    assert.equal(cApply.value.document.version, 1, "the document advanced correctly (version 1)");
    const docC = JSON.parse(readFileSync(join(dirC, "p19", "persona-associations.json"), "utf-8")) as P19PersonaDocument;
    assert.equal(docC.version, 1, "the disk document is at version 1");
    assert.equal(docC.records.length, 1, "the disk document carries the NEW record");
    assert.equal(docC.updatedBy, "op-c", "the disk document is attributed to the operator");

    // ====================================================================
    // (d) CORRUPT-store handling PRESERVED (fail closed — NEVER a
    // silent allow).
    // ====================================================================
    const dirD = join(gwDir, "d");
    const recsD = [makeRecord("assoc-w24-d", P19_RIG_PRINCIPALS.MANU_WEBUI, [P19_RIG_PRINCIPALS.MANU_WA])];
    // (d1) a store whose file is corrupt AT CONSTRUCTION: the FIRST
    // construction creates the p19/ directory (the file is ABSENT => the
    // store is healthy); the file is THEN corrupted externally:
    const storeD0 = new P19PersonaAssociationStore({ dataDir: dirD });
    assert.equal(storeD0.loadState(), "absent", "the file is ABSENT before the corruption");
    writeFileSync(join(dirD, "p19", "persona-associations.json"), "{ this is NOT a valid persona-association document", "utf-8");
    const storeD1 = new P19PersonaAssociationStore({ dataDir: dirD });
    assert.equal(storeD1.loadState(), "corrupt", "the corrupt file is discovered at construction");
    recordAttempt("w24-d-corrupt-attempt-1", P19_RIG_PRINCIPALS.MANU_WEBUI);
    const d1 = storeD1.applyIfVersion(0, recsD, "op-d");
    assert.equal(d1.applied, false, "applyIfVersion on a CORRUPT store is REFUSED (fail closed — NEVER a silent allow)");
    if (d1.applied) return;
    assert.equal(d1.code, "store_corrupt", "the explicit refusal code is store_corrupt");
    // (d2) a file corrupted EXTERNALLY AFTER construction: the FRESH
    // re-read discovers it (fail closed — never a silent allow):
    mkdirSync(join(gwDir, "e"), { recursive: true });
    const dirD2 = join(gwDir, "e");
    const storeD2 = new P19PersonaAssociationStore({ dataDir: dirD2 });
    const dSeed = storeD2.applyIfVersion(0, recsD, "op-d");
    assert.equal(dSeed.applied, true, "the seed write on the healthy store succeeded");
    if (!dSeed.applied) return;
    writeFileSync(join(dirD2, "p19", "persona-associations.json"), '{"storeVersion": 1, "version": 99, "records": []}', "utf-8");
    recordAttempt("w24-d-corrupt-attempt-2", P19_RIG_PRINCIPALS.MANU_WEBUI);
    const d2 = storeD2.applyIfVersion(1, recsD, "op-d");
    assert.equal(d2.applied, false, "the externally corrupted file is REFUSED at the FRESH re-read (fail closed)");
    if (d2.applied) return;
    assert.equal(d2.code, "store_corrupt", "the explicit refusal code is store_corrupt");

    // ====================================================================
    // (e) P19-R07 (BC10 refinement): CONCURRENCY between a REVOCATION
    // and a NEW ASSOCIATION — a concurrent write must NOT be able to
    // ACCIDENTALLY RESTORE a revoked link. TWO concurrent writers over
    // the SAME dataDir: B REVOES the record (the tombstone lands at
    // version 2); A — whose cache is STALE at version 1 — attempts to
    // RE-ASSOCIATE the SAME record (restoring it ACTIVE). The FRESH
    // re-read at A's version check observes B's revocation => A is
    // REFUSED (version_conflict) and the TOMBSTONE SURVIVES (the
    // revoked link is NEVER resurrected by the concurrent write).
    // ====================================================================
    const dirF = join(gwDir, "f");
    const seedF = new P19PersonaAssociationStore({ dataDir: dirF });
    const seedFRec = makeRecord("assoc-w24-e", P19_RIG_PRINCIPALS.MANU_WEBUI, [P19_RIG_PRINCIPALS.MANU_WA]);
    const seedFRes = seedF.applyIfVersion(0, [seedFRec], "op-seed-e");
    assert.equal(seedFRes.applied, true, "CASE E: the seed write lands (the record is ACTIVE at version 1)");
    if (!seedFRes.applied) return;
    // BOTH instances load the store BEFORE any concurrent write (their
    // caches are at version 1 — the staleness precondition):
    const storeEB = new P19PersonaAssociationStore({ dataDir: dirF });
    const storeEA = new P19PersonaAssociationStore({ dataDir: dirF });
    assert.equal(storeEB.read().version, 1, "CASE E: instance B loads the store at version 1");
    assert.equal(storeEA.read().version, 1, "CASE E: instance A loads the store at version 1");
    // Writer B REVOKES the record (the tombstone: version 2, state
    // "revoked" — the SAME record id, the explicit revocation evidence):
    const tombstoneF: P19AssociationRecord = {
      ...seedFRec,
      version: 2,
      state: "revoked",
      updatedAt: 1700000001000,
      revokedAt: 1700000001000,
      revokedBy: "op-revoke-e",
      contentHash: p19RecordContentHash({ recordId: "assoc-w24-e", principal: P19_RIG_PRINCIPALS.MANU_WEBUI, associated: [P19_RIG_PRINCIPALS.MANU_WA], version: 2, state: "revoked" }),
    };
    recordAttempt("w24-e-revoke", P19_RIG_PRINCIPALS.MANU_WEBUI);
    const eRevoke = storeEB.applyIfVersion(1, [tombstoneF], "op-revoke-e");
    assert.equal(eRevoke.applied, true, "CASE E: the revocation lands (the tombstone advances the document to version 2)");
    if (!eRevoke.applied) return;
    // Writer A — a SEPARATE instance whose cache is STALE at version 1 —
    // attempts to RE-ASSOCIATE the SAME record (restore it ACTIVE — the
    // ACCIDENTAL RESTORE the external direction forbids):
    recordAttempt("w24-e-reassociate-stale", P19_RIG_PRINCIPALS.MANU_WEBUI);
    const eReAssoc = storeEA.applyIfVersion(1, [seedFRec], "op-reassociate-e");
    assert.equal(eReAssoc.applied, false, "CASE E: the STALE concurrent re-association is REFUSED (the FRESH re-read observes the revocation — WITHOUT the fresh re-read the tombstone would be ACCIDENTALLY RESTORED: the LOST revocation)");
    if (eReAssoc.applied) return;
    assert.equal(eReAssoc.code, "version_conflict", "CASE E: the explicit refusal code is version_conflict");
    // THE TOMBSTONE SURVIVES: the LIVE reader (a FRESH full load — the
    // discipline the governed dispatch uses) + the RAW disk bytes both
    // observe version 2 with the record REVOKED (never restored):
    const liveE = p19LiveDocumentReader(dirF)();
    assert.equal(liveE.version, 2, "CASE E: the document is at version 2 (the revocation stands)");
    assert.equal(liveE.records.length, 1, "CASE E: the record COUNT is unchanged (the tombstone — never a deletion, never a restoration)");
    assert.equal(liveE.records[0].state, "revoked", "CASE E: the revoked link is NOT accidentally restored (the tombstone is INTACT)");
    assert.equal(liveE.updatedBy, "op-revoke-e", "CASE E: the document is attributed to the revoking writer (the stale writer NEVER wrote)");
    const diskE = JSON.parse(readFileSync(join(dirF, "p19", "persona-associations.json"), "utf-8")) as P19PersonaDocument;
    assert.equal(diskE.version, 2, "CASE E: the disk bytes are at version 2");
    assert.equal(diskE.records[0].state, "revoked", "CASE E: the disk bytes carry the INTACT tombstone");
    // MUTATION-CHECK: reverting the fresh re-read (the cached read
    // again) => A's stale version check PASSES => the re-association
    // APPLIES => the revoked link is RESTORED => THIS STEP FAILS.

    // ====================================================================
    // (f) P19-R07 (BC10 refinement): the SAME coherence at the
    // ADMINISTRATION level — instance A holds a NEW-ASSOCIATION preview
    // taken at version N; instance B revokes the record (the version
    // advances); A's apply is REFUSED (preview_stale — the document
    // version moved) and the document reflects the WINNER (the tombstone
    // survives). A NEW explicit re-association (a NEW host-assigned
    // record id — the tombstone keeps its id) applies AFTER and the
    // intended sharing is restored WITHOUT resurrecting the tombstone.
    // ====================================================================
    const dirG = join(gwDir, "g");
    const adminF = new P19PersonaAdministrationService({ dataDir: dirG });
    const fSeed = applyP19Association(adminF, "assoc-w24-f-seed", P19_RIG_PRINCIPALS.MANU_WEBUI, [P19_RIG_PRINCIPALS.MANU_WA], "op-f-seed");
    assert.equal(fSeed.ok, true, "CASE F: the seed association lands (version 1)");
    if (!fSeed.ok) return;
    // Instance A takes a NEW-ASSOCIATION preview at version 1:
    const fProposal = adminF.propose({ recordId: "assoc-w24-f-new", principal: P19_RIG_PRINCIPALS.LUCA_WA, associated: [P19_RIG_PRINCIPALS.C_TG] }, "op-f");
    assert.equal(fProposal.ok, true, "CASE F: the new-association proposal is accepted");
    if (!fProposal.ok) return;
    const fPreview = adminF.preview(fProposal.value, "op-f");
    assert.equal(fPreview.ok, true, "CASE F: the new-association preview is taken at version 1");
    if (!fPreview.ok) return;
    // Instance B (a SEPARATE service over the SAME dataDir) REVOKES the
    // seeded record (the document advances to version 2 — the tombstone):
    const adminF2 = new P19PersonaAdministrationService({ dataDir: dirG });
    const fRevokePrev = adminF2.previewRevocation("assoc-w24-f-seed", "op-f-revoke");
    assert.equal(fRevokePrev.ok, true, "CASE F: the revocation preview is issued");
    if (!fRevokePrev.ok) return;
    const fRevoke = adminF2.applyRevocation(fRevokePrev.value, "op-f-revoke");
    assert.equal(fRevoke.ok, true, "CASE F: the revocation lands (version 2 — the tombstone)");
    if (!fRevoke.ok) return;
    // Instance A applies its STALE preview => REFUSED (the document
    // version moved — preview_stale; the concurrent revocation wins):
    recordAttempt("w24-f-admin-stale-apply", P19_RIG_PRINCIPALS.LUCA_WA);
    const fStale = adminF.apply(fProposal.value, fPreview.value, "op-f");
    assert.equal(fStale.ok, false, "CASE F: the stale new-association preview is REFUSED (the concurrent revocation is honoured)");
    if (fStale.ok) return;
    // The refusal surfaces at the FRESH CAS re-read (version_conflict):
    // instance A's in-memory cache is STALE (version 1), so the
    // preview-level version check passes against the cache and the
    // write is refused by the fresh disk re-read inside applyIfVersion —
    // the SAME fail-closed discipline (a stale / concurrent write is
    // NEVER allowed to land).
    assert.equal(fStale.code, "version_conflict", "CASE F: the explicit refusal code is version_conflict (the fresh CAS re-read refuses the stale write)");
    // The document reflects the WINNER (the tombstone survives — NO
    // restoration): the LIVE reader + the raw disk bytes:
    const liveF = p19LiveDocumentReader(dirG)();
    assert.equal(liveF.version, 2, "CASE F: the document is at version 2 (the revocation stands)");
    assert.equal(liveF.records.find((r) => r.recordId === "assoc-w24-f-seed")?.state, "revoked", "CASE F: the tombstone SURVIVES (the stale write never landed)");
    assert.ok(!liveF.records.some((r) => r.recordId === "assoc-w24-f-new"), "CASE F: the stale new-association record NEVER landed");
    const diskF = JSON.parse(readFileSync(join(dirG, "p19", "persona-associations.json"), "utf-8")) as P19PersonaDocument;
    assert.equal(diskF.records.length, 1, "CASE F: the disk carries ONLY the tombstone (the stale write never landed)");
    // A NEW explicit re-association (a NEW host-assigned record id — the
    // tombstone keeps its id) applies AFTER on the CURRENT version: the
    // intended sharing is restored WITHOUT resurrecting the tombstone.
    // (A FRESH service instance over the SAME dataDir loads the WINNER
    // state from DISK — version 2 with the tombstone — and its explicit
    // act advances the document; the stale instance A NEVER writes.)
    const adminF3 = new P19PersonaAdministrationService({ dataDir: dirG });
    assert.equal(adminF3.store().read().version, 2, "CASE F: the fresh instance loads the WINNER state (version 2 — the tombstone)");
    recordAttempt("w24-f-admin-reapply", P19_RIG_PRINCIPALS.LUCA_WA);
    const fFreshProposal = adminF3.propose({ recordId: "assoc-w24-f-new2", principal: P19_RIG_PRINCIPALS.LUCA_WA, associated: [P19_RIG_PRINCIPALS.C_TG] }, "op-f");
    assert.equal(fFreshProposal.ok, true, "CASE F: the fresh re-association proposal is accepted (a NEW record id — the tombstone keeps its id)");
    if (!fFreshProposal.ok) return;
    const fFreshPreview = adminF3.preview(fFreshProposal.value, "op-f");
    assert.equal(fFreshPreview.ok, true, "CASE F: the fresh preview is taken at version 2");
    if (!fFreshPreview.ok) return;
    const fFresh = adminF3.apply(fFreshProposal.value, fFreshPreview.value, "op-f");
    assert.equal(fFresh.ok, true, "CASE F: the explicit re-association applies (version 3)");
    if (!fFresh.ok) return;
    assert.equal(fFresh.value.document.version, 3, "CASE F: the document advanced to version 3");
    const diskF2 = JSON.parse(readFileSync(join(dirG, "p19", "persona-associations.json"), "utf-8")) as P19PersonaDocument;
    assert.equal(diskF2.records.length, 2, "CASE F: the disk carries the tombstone + the NEW record");
    assert.equal(diskF2.records.find((r) => r.recordId === "assoc-w24-f-seed")?.state, "revoked", "CASE F: the tombstone is STILL intact (NO resurrection — the new explicit act carries a NEW id)");
    assert.equal(diskF2.records.find((r) => r.recordId === "assoc-w24-f-new2")?.state, "active", "CASE F: the NEW explicit re-association is ACTIVE");
    // MUTATION-CHECK: skipping the version recheck (relying only on the
    // CAS against a cached document) => the stale apply would land =>
    // THIS STEP FAILS.

    // ====================================================================
    // The INDEPENDENT counter: EXACTLY the ACTUAL write attempts were
    // recorded, EACH with a UNIQUE executionId (the file count is NEVER
    // the proof — the codes + the bytes above are).
    // ====================================================================
    const invs = readP19Invocations(counterLog);
    assert.equal(invs.length, 11, "the counter recorded EXACTLY the 11 write attempts");
    const ids = new Set(invs.map((r) => r.executionId));
    assert.equal(ids.size, 11, "every attempt carries a UNIQUE executionId");
    assert.deepEqual(invs.map((r) => r.label), [
      "w24-a-first-apply",
      "w24-a-stale-apply",
      "w24-b-instance-a-write",
      "w24-b-instance-b-stale-write",
      "w24-c-positive-apply",
      "w24-d-corrupt-attempt-1",
      "w24-d-corrupt-attempt-2",
      "w24-e-revoke",
      "w24-e-reassociate-stale",
      "w24-f-admin-stale-apply",
      "w24-f-admin-reapply",
    ], "the counter is correlated to the acts IN ORDER");
  } finally {
    rmSync(gwDir, { recursive: true, force: true });
  }
}

test("P19-R04-W24: CAS COHERENCE — la verifica di versione di applyIfVersion è SEMPRE contro lo stato PERSISTITO corrente (fresh re-read dal disco — mai una cache stantia): (a) lo stallo dentro il processo è rifiutato (version_conflict); (b) la COERENZA TRA ISTANZE concorrenti sullo STESSO dataDir — l'istanza B costruita prima con cache alla versione N, dopo la scrittura dell'istanza A (file -> N+1), B è rifiutato (version_conflict) e il LOST UPDATE NON atterra (il documento resta alla versione N+1 con i record di A intatti); (c) controllo positivo (preview+apply fresca sull'aggiornamento corrente avanza correttamente); (d) lo store CORROTTO resta rifiutato con store_corrupt (fail closed — mai un allow silenzioso); contatore INDIPENDENTE con executionId UNICO per ogni TENTATIVO di scrittura effettivo — P19-R07 (verdetto REV-G-001-77, RAFFINAMENTO BC10): la CONCURRENZA REVOCA vs NUOVA ASSOCIAZIONE (caso e: due writer concorrenti sullo STESSO dataDir — la revoca vincente atterra, la ri-associazione stale che tenta di RISTABILIRE il link revocato è RIFIUTATA version_conflict dal fresh CAS re-read e il TOMBSTONE sopraVVIVE — una scrittura concorrente NON PUO' restore accidentalmente un link revocato; caso f: la stessa coerenza al livello ADMINISTRATION — la preview stale è rifiutata, il documento riflette il vincente e una NUOVA esplicita ri-associazione (NEW record id) ripristina la condivisione senza resuscitare il tombstone)", async () => {
  await main();
});
