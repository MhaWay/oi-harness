/**
 * G001-P19-A (REV-G-001-73 / REV-G-001-74) — W13: NESSUNA TRANSITIVITÀ
 * IMPLICITA (P19-BC02 / §11.2): A↔B e B↔C NON yieldano A→C — l'accesso
 * A→C richiede una RELAZIONE ESPlicitamente autorizzata (nessuna catena
 * di fiducia implicitita).
 *
 * LE PROVE (positive AND negative — each capable of failing):
 *   1. NEGATIVE control (la prova principale): i record espliciti
 *      A↔B e B↔C esistono => i link DIRETTI tengono (A→B condivide;
 *      B→C condivide) MA A→C NON condivide (mayShareIdentities false;
 *      associatedIdentities di A riporta B ONLY; l'effetto controllato
 *      NON esegue — il contatore INDIPENDENTE conta SOLO i link
 *      diretti). Una implementazione che inferisse la transittività
 *      fallirebbe qui.
 *   2. Le primitive FROZEN direttamente: resolveAssociatedIdentities
 *      riporta SOLO i link DIRETTI espliciti (A->[B], B->[C], C->[]);
 *      NESSUNA catena è inferita.
 *   3. POSITIVE control (anti-vacuità): una TERZA associazione
 *      ESPlicita C↔A (la relazione direttamente autorizzata) RIPRISTINA
 *      la condivisione A→C (il contatore avanza) — dimostra che il
 *      rifiuto di A→C derivava dall'ASSENZA della relazione esplicita
 *      (non da un registro rotto: il witness PUÒ fallire in
 *      entrambe le direzioni).
 *   4. ASSOCIAZIONE ≠ AUTOREVOLITÀ nel contesto transitivo: l'assenza
 *      di A→C NON è un fallimento del gate perimetro (il gate ammette
 *      sotto la policy PROPRIA di A) — la condivisione è l'UNICO
 *      elemento negato (la catena non è un canale di elevation).
 *
 * SEAM DISCIPLINE: le primitive FROZEN (resolveAssociatedIdentities /
 * mayShareIdentities / evaluateChannelAction) + il P17 LIVE resolution +
 * il P19 LIVE association reader sono RIUSATI (la STESSA catena che il
 * gateway compone). NO seconda identity model. Node
 * --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: synthetic identities; NO real
 * communication. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { derivePrincipal, mayShareIdentities, resolveAssociatedIdentities } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import {
  createP19Rig, applyP19Association, readP19Invocations,
  BIND_MANU_WEBUI, BIND_MANU_WA, BIND_C_TG,
  P19_RIG_PRINCIPALS,
} from "./p19-rig.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

const OPERATOR = "host-admin";
const POLICY: ChannelPolicy = { actionWhitelist: ["chat", "memory.read"], readableMemory: ["personal"] };

async function main() {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p19-w13-no-implicit-transitivity"), "the suite IS registered in the manifest");

  const gwDir = mkdtempSync(join(tmpdir(), "oi-p19w13-"));
  const rig = createP19Rig({ dataDir: gwDir });

  try {
    // Le TRE identità (A = Manu WebUI, B = Manu WhatsApp, C = telegram).
    const A = P19_RIG_PRINCIPALS.MANU_WEBUI;
    const B = P19_RIG_PRINCIPALS.MANU_WA;
    const C = P19_RIG_PRINCIPALS.C_TG;
    assert.notEqual(A, B); assert.notEqual(B, C); assert.notEqual(A, C);
    rig.seedPolicy(A, "admin", POLICY, OPERATOR);
    rig.seedPolicy(B, "admin", POLICY, OPERATOR);
    rig.seedPolicy(C, "admin", POLICY, OPERATOR);

    // ======================================================================
    // STEP 1 — i record ESPliciti A↔B e B↔C (la catena DIRETTA).
    // ======================================================================
    const r1 = applyP19Association(rig.admin, "assoc-w13-ab", A, [B], OPERATOR);
    assert.equal(r1.ok, true, "the explicit A<->B record applies");
    if (!r1.ok) return;
    const r2 = applyP19Association(rig.admin, "assoc-w13-bc", B, [C], OPERATOR);
    assert.equal(r2.ok, true, "the explicit B<->C record applies");
    if (!r2.ok) return;
    assert.equal(r2.value.document.version, 2, "the CAS advanced the document to version 2");

    // ======================================================================
    // STEP 2 — le primitive FROZEN: SOLO i link DIRETTI (nessuna catena
    // inferita).
    // ======================================================================
    const vector = rig.readAssociations().associations;
    assert.deepEqual([...resolveAssociatedIdentities(BIND_MANU_WEBUI, vector)], [B], "A's resolved identities = the DIRECT link ONLY (B)");
    assert.deepEqual([...resolveAssociatedIdentities(BIND_MANU_WA, vector)], [C], "B's resolved identities = the DIRECT link ONLY (C)");
    assert.deepEqual([...resolveAssociatedIdentities(BIND_C_TG, vector)], [], "C resolves NOTHING (C is the TARGET of an explicit link, never a source of implicit reach)");
    assert.equal(mayShareIdentities(BIND_MANU_WEBUI, BIND_MANU_WA, vector), true, "A->B shares (the DIRECT explicit link)");
    assert.equal(mayShareIdentities(BIND_MANU_WA, BIND_C_TG, vector), true, "B->C shares (the DIRECT explicit link)");
    assert.equal(mayShareIdentities(BIND_MANU_WEBUI, BIND_C_TG, vector), false, "A->C does NOT share (P19-BC02: NO implicit transitivity — A↔B + B↔C NEVER yields A->C)");

    // ======================================================================
    // STEP 3 — i dispatch osservati: i link DIRETTI producono EFFETTI;
    // A->C NON produce EFFETTI (il contatore INDIPENDENTE è la prova).
    // ======================================================================
    const dAB = rig.dispatchSharedRead({ binding: BIND_MANU_WEBUI, targetBinding: BIND_MANU_WA, effectLabel: "w13-a-to-b" });
    assert.equal(dAB.admitted, true, "A->B: the FROZEN gate admits under A's OWN policy");
    assert.equal(dAB.shared, true, "A->B: the sharing holds (the DIRECT link)");
    assert.equal(dAB.effectExecuted, true, "A->B: the controlled effect executes");
    const dBC = rig.dispatchSharedRead({ binding: BIND_MANU_WA, targetBinding: BIND_C_TG, effectLabel: "w13-b-to-c" });
    assert.equal(dBC.shared, true, "B->C: the sharing holds (the DIRECT link)");
    assert.equal(dBC.effectExecuted, true, "B->C: the controlled effect executes");
    assert.equal(rig.invocations().length, 2, "EFFETTI OSSERVATI = 2 (the DIRECT links ONLY — the INDEPENDENT counter)");

    // LA PROVA PRINCIPALE (NEGATIVE): A->C NON condivide — NESSUNA
    // transittività implicita (il contatore resta FROZEN a 2).
    const dAC = rig.dispatchSharedRead({ binding: BIND_MANU_WEBUI, targetBinding: BIND_C_TG, effectLabel: "w13-a-to-c-transitive" });
    assert.equal(dAC.admitted, true, "A->C: the FROZEN gate STILL admits under A's OWN policy (the absence of the link is NOT a policy failure — it is NOT an elevation channel either)");
    assert.equal(dAC.shared, false, "A->C: the sharing does NOT hold (NESSUNA transitività implicita — P19-BC02)");
    assert.deepEqual(dAC.associatedIdentities, [B], "associatedIdentities reports the DIRECT link ONLY (B) — C is NEVER reached implicitly");
    assert.equal(dAC.effectExecuted, false, "A->C: the controlled effect does NOT execute");
    assert.equal(rig.invocations().length, 2, "the INDEPENDENT counter is FROZEN at EXACTLY 2 (the transitive reach produced ZERO effects)");

    // ======================================================================
    // STEP 4 — POSITIVE control ANTI-VACUITÀ: la relazione ESPlicita
    // C↔A (direttamente autorizzata) RIPRISTINA la condivisione A->C.
    // ======================================================================
    const r3 = applyP19Association(rig.admin, "assoc-w13-ca", C, [A], OPERATOR);
    assert.equal(r3.ok, true, "the EXPLICIT C<->A record applies (the directly authorized relationship)");
    if (!r3.ok) return;
    assert.equal(r3.value.document.version, 3, "the CAS advanced the document to version 3");
    const vector2 = rig.readAssociations().associations;
    assert.equal(mayShareIdentities(BIND_MANU_WEBUI, BIND_C_TG, vector2), true, "A->C shares NOW (the EXPLICIT directly-authorized relationship — BC02 satisfied by an ESPlicit record, NOT by a chain)");
    const dAC2 = rig.dispatchSharedRead({ binding: BIND_MANU_WEBUI, targetBinding: BIND_C_TG, effectLabel: "w13-a-to-c-explicit" });
    assert.equal(dAC2.shared, true, "A->C: the sharing holds through the EXPLICIT record");
    assert.equal(dAC2.effectExecuted, true, "A->C: the controlled effect executes through the EXPLICIT record");
    assert.equal(rig.invocations().length, 3, "EFFETTI OSSERVATI = 3 (the explicit relationship — the witness CAN fail in both directions)");

    // I record su disco: TRE record DIRETTI espliciti (nessuna forma di
    // catena; ogni record porta SOLO i link dichiarati).
    const docBytes = JSON.parse(readFileSync(join(gwDir, "p19", "persona-associations.json"), "utf-8")) as { version: number; records: Array<{ recordId: string; principal: string; associated: string[]; state: string }> };
    assert.equal(docBytes.version, 3, "the disk document is at version 3");
    assert.equal(docBytes.records.length, 3, "EXACTLY THREE explicit records (one per directly authorized relationship)");
    const ab = docBytes.records.find((r) => r.recordId === "assoc-w13-ab");
    const bc = docBytes.records.find((r) => r.recordId === "assoc-w13-bc");
    const ca = docBytes.records.find((r) => r.recordId === "assoc-w13-ca");
    assert.ok(ab && bc && ca, "all THREE records are durable on disk");
    assert.deepEqual(ab?.associated, [B], "record A<->B carries the DIRECT link ONLY");
    assert.deepEqual(bc?.associated, [C], "record B<->C carries the DIRECT link ONLY");
    assert.deepEqual(ca?.associated, [A], "record C<->A carries the DIRECT link ONLY");
  } finally {
    rmSync(gwDir, { recursive: true, force: true });
  }
}

test("P19-A-W13: NESSUNA TRANSITIVITÀ IMPLICITA (P19-BC02/§11.2) — A↔B e B↔C espliciti => i link DIRETTI tengono (A->B, B->C: effetti 2) MA A->C NON condivide (mayShareIdentities false; associatedIdentities = B ONLY; l'effetto NON esegue — contatore FROZEN a 2); resolveAssociatedIdentities FROZEN riporta SOLO i link DIRETTI; il positive control anti-vacuità (la relazione ESPlicita C↔A ripristina A->C — contatore 3) dimostra che l'isolamento derivava dall'ASSENZA della relazione esplicita (il witness PUÒ fallire in entrambe le direzioni)", async () => {
  await main();
});
