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
    // The INDEPENDENT counter: EXACTLY the ACTUAL write attempts were
    // recorded, EACH with a UNIQUE executionId (the file count is NEVER
    // the proof — the codes + the bytes above are).
    // ====================================================================
    const invs = readP19Invocations(counterLog);
    assert.equal(invs.length, 7, "the counter recorded EXACTLY the 7 write attempts");
    const ids = new Set(invs.map((r) => r.executionId));
    assert.equal(ids.size, 7, "every attempt carries a UNIQUE executionId");
    assert.deepEqual(invs.map((r) => r.label), [
      "w24-a-first-apply",
      "w24-a-stale-apply",
      "w24-b-instance-a-write",
      "w24-b-instance-b-stale-write",
      "w24-c-positive-apply",
      "w24-d-corrupt-attempt-1",
      "w24-d-corrupt-attempt-2",
    ], "the counter is correlated to the acts IN ORDER");
  } finally {
    rmSync(gwDir, { recursive: true, force: true });
  }
}

test("P19-R04-W24: CAS COHERENCE — la verifica di versione di applyIfVersion è SEMPRE contro lo stato PERSISTITO corrente (fresh re-read dal disco — mai una cache stantia): (a) lo stallo dentro il processo è rifiutato (version_conflict); (b) la COERENZA TRA ISTANZE concorrenti sullo STESSO dataDir — l'istanza B costruita prima con cache alla versione N, dopo la scrittura dell'istanza A (file -> N+1), B è rifiutato (version_conflict) e il LOST UPDATE NON atterra (il documento resta alla versione N+1 con i record di A intatti); (c) controllo positivo (preview+apply fresca sull'aggiornamento corrente avanza correttamente); (d) lo store CORROTTO resta rifiutato con store_corrupt (fail closed — mai un allow silenzioso); contatore INDIPENDENTE con executionId UNICO per ogni TENTATIVO di scrittura effettivo", async () => {
  await main();
});
