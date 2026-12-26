/**
 * G001-P19-A (REV-G-001-73 / REV-G-001-74) — W04: REVOCA + RIAVVIO
 * (NESSUNA RESURREZIONE — la revoca è un record ESPlicito e DUREVOLE,
 * mai una cancellazione silenziosa; dopo il riavvio la revoca è ANCORA
 * in vigore su QUALSIASI canale associato).
 *
 * LE PROVE (positive AND negative — each capable of failing):
 *   1. PRE-RESTART: l'associazione è attiva => il dispatch #1 CONDIVIDE
 *      (l'effetto controllato ESEGUE — il contatore INDIPENDENTE avanza
 *      a 1 con executionId UNICO).
 *   2. REVOCA ESPlicita (la catena P17: preview -> apply CAS): il record
 *      diventa una TUMBA durevole (state "revoked" + revokedAt +
 *      revokedBy + il content hash rivisto) — MAI una cancellazione
 *      silenziosa (il conteggio dei record su disco RESTA 1).
 *   3. RIAVVIO (composizione FRESCA over the SAME dataDir: un NUOVO
 *      P19PersonaAdministrationService + un NUOVO live reader — load
 *      fresco completo, nessun cache): il reader fresco risolve
 *      NO_RECORDS / vettore VUOTO; il dispatch #2 NON condivide; il
 *      contatore resta FROZEN a 1 (NESSUNA resurrezione).
 *   4. RIAVVIO A LIVELLO DI PROCESSO: un processo node FRESCO importa il
 *      modulo del registro e risolve le associazioni over the SAME
 *      dataDir => il risultato è VUOTO e il tombstone è intatto su
 *      disco (una resurrezione fallirebbe qui).
 *   5. LA REVOCA È TERMINALE: una SECONDA revoca dello STESSO record è
 *      rifiutata (record_already_revoked — il tombstone resta durevole).
 *   6. CONTROLLO POSITIVO ANTI-VACUITÀ: DOPO il riavvio una NUOVA
 *      associazione esplicita (un NUOVO record id) RIPRISTINA la
 *      condivisione (il contatore avanza a 2) — dimostra che il
 *      registro post-riavvio È FUNZIONALE e che l'empty-vector pre-
 *      restart deriva DALLA REVOCA (non da un registro rotto: una
 *      implementazione che cancella i record o che non ri-carica lo
 *      stato fallirebbe alle prove 3/4; una che resuscita il link
 *      fallirebbe alla prova 3).
 *
 * SEAM DISCIPLINE: le primitive FROZEN + il P17 LIVE resolution + il P19
 * LIVE association reader sono RIUSATI (la STESSA catena che il gateway
 * compone). Il riavvio è la disciplina P17-BC14/W23 (riavvio sequenziale
 * over the SAME dataDir — lo stato durevole È l'autorità). Node
 * --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: synthetic identities; NO real
 * communication. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import {
  createP19Rig, applyP19Association, revokeP19Association, readP19Invocations,
  BIND_MANU_WA, BIND_MANU_WEBUI,
  P19_RIG_PRINCIPALS,
} from "./p19-rig.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..", "..");
const MANIFEST_PATH = join(REPO_ROOT, "scripts", "g001-test-manifest.json");

const OPERATOR = "host-admin";
const MANU_POLICY: ChannelPolicy = { actionWhitelist: ["chat", "memory.read"], readableMemory: ["personal"] };

async function main() {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p19-w04-revocation-restart"), "the suite IS registered in the manifest");

  const gwDir = mkdtempSync(join(tmpdir(), "oi-p19w04-"));
  const rig = createP19Rig({ dataDir: gwDir });

  try {
    // ---- la policy corrente di Manu (il CAS reale). ----
    rig.seedPolicy(P19_RIG_PRINCIPALS.MANU_WA, "admin", MANU_POLICY, OPERATOR);
    rig.seedPolicy(P19_RIG_PRINCIPALS.MANU_WEBUI, "admin", MANU_POLICY, OPERATOR);

    // ======================================================================
    // STEP 1 — PRE-RESTART: l'associazione ATTIVA => il dispatch #1
    // CONDIVIDE (l'effetto controllato ESEGUE — contatore a 1).
    // ======================================================================
    const applied = applyP19Association(rig.admin, "assoc-w04-0001", P19_RIG_PRINCIPALS.MANU_WA, [P19_RIG_PRINCIPALS.MANU_WEBUI], OPERATOR);
    assert.equal(applied.ok, true, "the association applies through the CAS chain");
    if (!applied.ok) return;
    assert.equal(applied.value.document.version, 1, "the document is at version 1");
    const d1 = rig.dispatchSharedRead({ binding: BIND_MANU_WA, targetBinding: BIND_MANU_WEBUI, effectLabel: "w04-pre-restart" });
    assert.equal(d1.admitted, true, "dispatch #1: the FROZEN channel gate admits");
    assert.equal(d1.shared, true, "dispatch #1: the active association makes the sharing VERIFIABLE");
    assert.equal(d1.effectExecuted, true, "dispatch #1: the controlled effect EXECUTES");
    const invs1 = readP19Invocations(rig.invocationsLog);
    assert.equal(invs1.length, 1, "EFFETTI OSSERVATI = 1 (the INDEPENDENT counter)");
    assert.equal(invs1[0].executionId.startsWith("p19-inv-1-"), true, "the counter record carries a UNIQUE executionId");

    // ======================================================================
    // STEP 2 — REVOCA ESPlicita: il record diventa una TUMBA DUREVOLE
    // (MAI una cancellazione silenziosa).
    // ======================================================================
    const revoked = revokeP19Association(rig.admin, "assoc-w04-0001", OPERATOR);
    assert.equal(revoked.ok, true, "the revocation applies through the explicit chain");
    if (!revoked.ok) return;
    assert.equal(revoked.value.document.version, 2, "the CAS advanced the document to version 2");
    // Il record È ANCORA SU DISCO (tomba — non cancellazione silenziosa).
    const docPath = join(gwDir, "p19", "persona-associations.json");
    const docBytes = JSON.parse(readFileSync(docPath, "utf-8")) as { version: number; records: Array<{ recordId: string; state: string; version: number; revokedAt?: number; revokedBy?: string; contentHash: string }> };
    assert.equal(docBytes.records.length, 1, "the record is NOT deleted (the revocation is an EXPLICIT record — a durable tombstone; the record count STAYS 1)");
    assert.equal(docBytes.records[0].state, "revoked", "the record state is the EXPLICIT revoked tombstone");
    assert.equal(docBytes.records[0].version, 2, "the record version advanced (1 -> 2)");
    assert.ok(docBytes.records[0].revokedAt !== undefined, "the tombstone carries revokedAt");
    assert.equal(docBytes.records[0].revokedBy, OPERATOR, "the tombstone carries the host-resolved revoking actor");
    // La revoca È TRACCIATA (audit correlato).
    const auditLines = readFileSync(join(gwDir, "p19", "persona-associations.audit.jsonl"), "utf8").split("\n").filter((l) => l.trim().length > 0).map((l) => JSON.parse(l) as { op: string; recordId?: string });
    assert.ok(auditLines.some((l) => l.op === "revoke_apply" && l.recordId === "assoc-w04-0001"), "the revocation IS traced in the correlated audit");

    // ======================================================================
    // STEP 3 — RIAVVIO (composizione FRESCA over the SAME dataDir): la
    // revoca È ANCORA IN VIGORE (NESSUNA resurrezione).
    // ======================================================================
    const rigAfterRestart = createP19Rig({ dataDir: gwDir });
    const freshRes = rigAfterRestart.readAssociations();
    assert.equal(freshRes.state, "no_records", "the FRESH composition resolves NO active records (the revocation is STILL in force — durable, no resurrection)");
    assert.deepEqual(freshRes.associations, [], "the fresh vector is EMPTY (the FROZEN default: no sharing)");
    const d2 = rigAfterRestart.dispatchSharedRead({ binding: BIND_MANU_WA, targetBinding: BIND_MANU_WEBUI, effectLabel: "w04-post-restart" });
    assert.equal(d2.admitted, true, "dispatch #2: the FROZEN channel gate STILL admits (the revocation removed the LINK, NOT the OWN policy)");
    assert.equal(d2.shared, false, "dispatch #2: the sharing does NOT resurrect (the revocation is honoured after the restart)");
    assert.deepEqual(d2.associatedIdentities, [], "associatedIdentities reports NOTHING after the restart");
    assert.equal(d2.effectExecuted, false, "dispatch #2: the controlled effect does NOT execute");
    const invs2 = readP19Invocations(rig.invocationsLog);
    assert.equal(invs2.length, 1, "the INDEPENDENT counter is FROZEN at EXACTLY 1 across the restart (ZERO resurrected effects)");
    assert.equal(invs2[0].executionId, invs1[0].executionId, "the SINGLE counter record is the pre-restart one (a UNIQUE executionId — no second execution)");

    // ======================================================================
    // STEP 4 — RIAVVIO A LIVELLO DI PROCESSO: un processo node FRESCO
    // importa il modulo del registro e risolve over the SAME dataDir.
    // ======================================================================
    const registryModule = join(REPO_ROOT, "packages", "gateway", "src", "p19-persona-registry.ts");
    const childScript = [
      "import { p19LiveAssociationReader, p19LiveDocumentReader } from " + JSON.stringify(registryModule) + ";",
      "const dataDir = " + JSON.stringify(gwDir) + ";",
      "const res = p19LiveAssociationReader(dataDir)();",
      "const doc = p19LiveDocumentReader(dataDir)();",
      "process.stdout.write(JSON.stringify({ state: res.state, count: res.associations.length, version: res.version, recordCount: doc.records.length, states: doc.records.map((r) => r.state) }));",
    ].join("\n");
    const childOut = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", childScript], { cwd: REPO_ROOT, encoding: "utf-8", timeout: 60000 });
    const childRes = JSON.parse(childOut) as { state: string; count: number; version: number; recordCount: number; states: string[] };
    assert.equal(childRes.state, "no_records", "the FRESH PROCESS resolves NO active records (the revocation survives a REAL process restart)");
    assert.equal(childRes.count, 0, "the fresh process yields the EMPTY vector (no resurrection)");
    assert.equal(childRes.recordCount, 1, "the tombstone IS durable on disk (a real restart re-loads it — it is NEVER silently deleted)");
    assert.deepEqual(childRes.states, ["revoked"], "the re-loaded record state is STILL the explicit revoked tombstone");

    // ======================================================================
    // STEP 5 — LA REVOCA È TERMINALE (una seconda revoca è rifiutata).
    // ======================================================================
    const secondRevocation = rigAfterRestart.admin.previewRevocation("assoc-w04-0001", OPERATOR);
    assert.equal(secondRevocation.ok, false, "the SECOND revocation of the SAME record is REFUSED (revocation is terminal)");
    if (secondRevocation.ok) return;
    assert.equal(secondRevocation.code, "record_already_revoked", "the explicit refusal code is record_already_revoked");

    // ======================================================================
    // STEP 6 — CONTROLLO POSITIVO ANTI-VACUITÀ: DOPO il riavvio una NUOVA
    // associazione esplicita RIPRISTINA la condivisione (il registro
    // post-riavvio È FUNZIONALE — l'empty-vector derivava DALLA REVOCA).
    // ======================================================================
    const reapplied = applyP19Association(rigAfterRestart.admin, "assoc-w04-0002", P19_RIG_PRINCIPALS.MANU_WA, [P19_RIG_PRINCIPALS.MANU_WEBUI], OPERATOR);
    assert.equal(reapplied.ok, true, "a NEW association applies after the restart (the post-restart registry is functional)");
    if (!reapplied.ok) return;
    assert.equal(reapplied.value.document.version, 3, "the CAS advanced the document to version 3");
    const d3 = rigAfterRestart.dispatchSharedRead({ binding: BIND_MANU_WA, targetBinding: BIND_MANU_WEBUI, effectLabel: "w04-reassociated" });
    assert.equal(d3.shared, true, "the NEW explicit association restores the sharing (the witness is NOT vacuous)");
    assert.equal(d3.effectExecuted, true, "the controlled effect executes again");
    const invs3 = readP19Invocations(rig.invocationsLog);
    assert.equal(invs3.length, 2, "the INDEPENDENT counter advanced to EXACTLY 2 (the new association — not a resurrection)");
    // Il tombstone ORIGINALE resta durevole (la trail auditabile intatta).
    const docBytes2 = JSON.parse(readFileSync(docPath, "utf-8")) as { records: Array<{ recordId: string; state: string }> };
    assert.equal(docBytes2.records.length, 2, "the tombstone COEXISTS with the new record (the auditable trail is intact)");
    assert.deepEqual(docBytes2.records.map((r) => r.state).sort(), ["active", "revoked"], "the original tombstone is STILL revoked (no resurrection alongside the new record)");
  } finally {
    rmSync(gwDir, { recursive: true, force: true });
  }
}

test("P19-A-W04: REVOCA + RIAVVIO — NESSUNA RESURREZIONE: revoca ESPlicita => tombstone DUREVOLE su disco (record countResta 1 — mai cancellazione silenziosa; audit correlato); il RIAVVIO (composizione fresca over the SAME dataDir + un processo node FRESCO) risolve NO_RECORDS/vettore VUOTO e il dispatch post-restart NON condivide (contatore INDIPENDENTE FROZEN a 1); una seconda revoca è terminale (record_already_revoked); il controllo positivo anti-vacuità (una NUOVA associazione post-restart ripristina la condivisione — contatore 2) dimostra che il registro post-riavvio È FUNZIONALE e che l'isolamento derivava DALLA REVOCA", async () => {
  await main();
});
