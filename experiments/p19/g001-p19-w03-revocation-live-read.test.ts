/**
 * G001-P19-A (REV-G-001-73 / REV-G-001-74) — W03: REVOCA DURATURE +
 * LIVE-READ durante conversazione APERTA (la condivisione cessa al NEXT
 * dispatch — mai cached; contatore INDIPENDENTE).
 *
 * LA PROVA (positive AND negative — each capable of failing):
 *   1. conversazione APERTA (il trasporto controllato P18: pairing ->
 *      CONNECTED, generazione G) + l'associazione ATTIVA => il dispatch #1
 *      AMMETTE la condivisione (associatedIdentities riporta il link;
 *      l'effetto controllato ESEGUE — il contatore INDIPENDENTE avanza a
 *      1 con executionId UNICO).
 *   2. REVOCA durante la conversazione aperta (la catena P17: revoca
 *      esplicita -> apply CAS; il record diventa una TUMBA durevole —
 *      MAI una cancellazione silenziosa). La conversazione NON si chiude
 *      (il trasporto resta CONNECTED sulla STESSA generazione G).
 *   3. il dispatch #2 (NEXT dispatch, STESSA conversazione aperta,
 *      STESSA istanza di reader — mai ricostruita) OSSERVA la revoca:
 *      associatedIdentities EMPTY + mayShareIdentities false + l'effetto
 *      NON esegue (il contatore resta FROZEN a 1). LA REVOCA È DURATURE:
 *      il record tombstone è su disco; il reader LIVE (load fresco a ogni
 *      dispatch) la re-deriva — MAI cached.
 *   4. LA PROVA ANTI-CACHE: il vettore osservato PRIMA della revoca
 *      DIVERGE da quello osservato DOPO (stesso reader, nessuna
 *      re-iniezione) — una implementazione cached fallirebbe qui.
 *
 * SEAM DISCIPLINE: le primitive FROZEN + il P17 LIVE resolution + il P19
 * LIVE association reader + il trasporto controllato P18 (l'ancoraggio
 * della conversazione aperta) sono RIUSATI. La revoca è una mutazione
 * CAS dello stato autorevole (stessa disciplina P17-BC15/BC05). Node
 * --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: synthetic identities; NO real
 * communication. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createP18Transport, P18_TRANSPORT_STATES } from "../whatsapp/p18-transport.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import type { ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import {
  createP19Rig, applyP19Association, revokeP19Association, readP19Invocations,
  BIND_MANU_WA, BIND_MANU_WEBUI,
  P19_RIG_PRINCIPALS, P19_RIG_ACCOUNT_WA,
} from "./p19-rig.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

const OPERATOR = "host-admin";
const MANU_POLICY: ChannelPolicy = { actionWhitelist: ["chat", "memory.read"], readableMemory: ["personal"] };

async function main() {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p19-w03-revocation-live-read"), "the suite IS registered in the manifest");

  const gwDir = mkdtempSync(join(tmpdir(), "oi-p19w03-"));
  const transDir = mkdtempSync(join(tmpdir(), "oi-p19w03-trans-"));
  const rig = createP19Rig({ dataDir: gwDir });

  try {
    // ---- la policy corrente di Manu (il CAS reale). ----
    rig.seedPolicy(P19_RIG_PRINCIPALS.MANU_WA, "admin", MANU_POLICY, OPERATOR);

    // ---- LA CONVERSAZIONE APERTA (il trasporto controllato P18 —
    // l'ancoraggio: pairing -> CONNECTED; la generazione G). ----
    const transport = createP18Transport({ account: P19_RIG_ACCOUNT_WA, stateDir: transDir });
    const pairing = transport.beginPairing();
    assert.equal(pairing.ok, true, "the synthetic pairing starts");
    const completed = await transport.completePairing();
    assert.equal(completed.ok, true, "the synthetic pairing completes");
    assert.equal(transport.state(), P18_TRANSPORT_STATES.CONNECTED, "the transport is CONNECTED (the conversation is OPEN)");
    const generationG = transport.connectionGeneration();
    assert.ok(generationG >= 1, "the connection generation is published");

    // ======================================================================
    // STEP 1 — l'associazione ATTIVA: il dispatch #1 AMMETTE la
    // condivisione (l'effetto controllato ESEGUE — contatore a 1).
    // ======================================================================
    const applied = applyP19Association(rig.admin, "assoc-w03-0001", P19_RIG_PRINCIPALS.MANU_WA, [P19_RIG_PRINCIPALS.MANU_WEBUI], OPERATOR);
    assert.equal(applied.ok, true, "the association applies through the CAS chain");
    if (!applied.ok) return;
    assert.equal(applied.value.document.version, 1, "the document is at version 1");
    const d1 = rig.dispatchSharedRead({ binding: BIND_MANU_WA, targetBinding: BIND_MANU_WEBUI, effectLabel: "w03-before-revocation" });
    assert.equal(d1.admitted, true, "dispatch #1: the FROZEN channel gate admits");
    assert.equal(d1.shared, true, "dispatch #1: the association makes the sharing VERIFIABLE");
    assert.deepEqual(d1.associatedIdentities, [P19_RIG_PRINCIPALS.MANU_WEBUI], "dispatch #1: associatedIdentities reports the link");
    assert.equal(d1.effectExecuted, true, "dispatch #1: the controlled effect EXECUTES");
    assert.equal(d1.associationVersion, 1, "dispatch #1 observed the document version 1");
    const invs1 = readP19Invocations(rig.invocationsLog);
    assert.equal(invs1.length, 1, "EFFETTI OSSERVATI = 1 (the INDEPENDENT counter — the file count is NOT the proof)");
    assert.equal(invs1[0].executionId.startsWith("p19-inv-1-"), true, "the counter record carries a UNIQUE executionId");

    // ======================================================================
    // STEP 2 — REVOCA durante la conversazione APERTA (la revoca
    // ESPlicita: preview -> apply CAS; il record diventa una TUMBA
    // durevole — MAI una cancellazione silenziosa).
    // ======================================================================
    const revoked = revokeP19Association(rig.admin, "assoc-w03-0001", OPERATOR);
    assert.equal(revoked.ok, true, "the revocation applies through the explicit chain");
    if (!revoked.ok) return;
    assert.equal(revoked.value.document.version, 2, "the CAS advanced the document to version 2");
    // LA CONVERSAZIONE NON SI CHIUDE: il trasporto resta CONNECTED sulla
    // STESSA generazione G (la revoca non è un disconnettersi).
    assert.equal(transport.state(), P18_TRANSPORT_STATES.CONNECTED, "the conversation stays OPEN (the revocation is NOT a disconnect)");
    assert.equal(transport.connectionGeneration(), generationG, "the connection generation is UNCHANGED (the same open conversation)");
    // Il record è una TUMBA DUREVOLE su disco (mai una cancellazione
    // silenziosa): il record ESPlicito porta lo stato "revoked" +
    // revokedAt + revokedBy + il content hash rivisto.
    const docBytes = JSON.parse(readFileSync(join(gwDir, "p19", "persona-associations.json"), "utf-8")) as { version: number; records: Array<{ recordId: string; state: string; version: number; revokedAt?: number; revokedBy?: string; contentHash: string }> };
    assert.equal(docBytes.version, 2, "the disk document is at version 2");
    assert.equal(docBytes.records.length, 1, "the record is NOT deleted (the revocation is an EXPLICIT record — a durable tombstone)");
    assert.equal(docBytes.records[0].state, "revoked", "the record state is the EXPLICIT revoked tombstone");
    assert.equal(docBytes.records[0].version, 2, "the record version advanced (1 -> 2)");
    assert.ok(docBytes.records[0].revokedAt !== undefined, "the tombstone carries revokedAt");
    assert.equal(docBytes.records[0].revokedBy, OPERATOR, "the tombstone carries the host-resolved revoking actor");

    // ======================================================================
    // STEP 3 — il dispatch #2 (NEXT dispatch, STESSA conversazione
    // aperta, STESSA istanza di reader) OSSERVA la revoca: la
    // condivisione CESSA al NEXT dispatch.
    // ======================================================================
    const d2 = rig.dispatchSharedRead({ binding: BIND_MANU_WA, targetBinding: BIND_MANU_WEBUI, effectLabel: "w03-after-revocation" });
    assert.equal(d2.admitted, true, "dispatch #2: the FROZEN channel gate STILL admits (the revocation removed the LINK, NOT the OWN policy)");
    assert.equal(d2.shared, false, "dispatch #2: the sharing CEASES (the revocation is honoured at the NEXT dispatch)");
    assert.deepEqual(d2.associatedIdentities, [], "dispatch #2: associatedIdentities reports NOTHING (the live reader re-read the durable tombstone)");
    assert.equal(d2.effectExecuted, false, "dispatch #2: the controlled effect does NOT execute");
    assert.equal(d2.associationVersion, 2, "dispatch #2 observed the document version 2 (the LIVE read — never cached)");
    // LA REVOCA È DURATUREVO: il tombstone è su disco; un RESTART
    // (istanza fresca del reader over the SAME dataDir) re-deriva la
    // STESSA revoca (nessuna resurrezione — la verifica completa è in
    // W04; qui l'unità minima: il reader fresco NON risolve il link).
    const freshReader = createP19Rig({ dataDir: gwDir }).readAssociations;
    const freshRes = freshReader();
    assert.equal(freshRes.state, "no_records", "a FRESH reader over the SAME dataDir resolves NO records (the revocation is DURATUREVO — durable record, no resurrection)");
    assert.deepEqual(freshRes.associations, [], "the fresh reader yields the EMPTY vector (the FROZEN default)");

    // ======================================================================
    // STEP 4 — LA PROVA ANTI-CACHE: il vettore PRIMA della revoca DIVERGE
    // da quello DOPO (STESSO reader, nessuna re-iniezione) — una
    // implementazione cached fallirebbe qui.
    // ======================================================================
    // Il reader del rig è UNA SOLA istanza (mai ricostruita tra i
    // dispatch): la freshness viene dal load fresco a ogni chiamata.
    const vecAfter = rig.readAssociations().associations;
    assert.deepEqual(vecAfter, [], "the SAME reader instance now yields the EMPTY vector (the revocation was observed WITHOUT re-injection)");
    // Il vettore catturato PRIMA della revoca (che avrebbe ancora il
    // link) DIVERGA da quello live DOPO: il caching fallirebbe qui.
    const capturedBefore = [{ principal: P19_RIG_PRINCIPALS.MANU_WA, associated: [P19_RIG_PRINCIPALS.MANU_WEBUI] }];
    assert.notDeepEqual(vecAfter, capturedBefore, "the live vector DIVERGES from the pre-revocation capture (never cached)");

    // ======================================================================
    // STEP 5 — il contatore INDIPENDENTE resta FROZEN a 1 (il dispatch #2
    // NON ha prodotto effetti; ogni riga del log PARSA).
    // ======================================================================
    const invs2 = readP19Invocations(rig.invocationsLog);
    assert.equal(invs2.length, 1, "the INDEPENDENT counter is FROZEN at EXACTLY 1 (the revocation froze the effects)");
    assert.equal(invs2[0].executionId, invs1[0].executionId, "the SINGLE counter record is the dispatch-#1 one (a UNIQUE executionId — no second execution)");
    // Il log è append-only: ogni riga parsA (una riga parziale LANCIEREbbe).
    for (const line of readFileSync(rig.invocationsLog, "utf8").split("\n").filter((l) => l.trim().length > 0)) {
      assert.ok(JSON.parse(line).executionId, "every counter line parses with a UNIQUE executionId");
    }
    assert.ok(existsSync(join(gwDir, "p19", "persona-associations.audit.jsonl")), "the correlated audit trail EXISTS");
  } finally {
    rmSync(gwDir, { recursive: true, force: true });
    rmSync(transDir, { recursive: true, force: true });
  }
}

test("P19-A-W03: REVOCA DURATURE + LIVE-READ — conversazione APERTA (trasporto controllato P18 CONNECTED, generazione G invariata): dispatch #1 con associazione attiva => condivisione + effetto (contatore 1); REVOCA esplicita durante la conversazione (record tombstone durevole su disco — mai cancellazione silenziosa); il dispatch #2 (NEXT dispatch, stessa conversazione, stesso reader) OSSERVA la revoca: condivisione cessa, contatore FROZEN a 1; la prova anti-cache (il vettore live diverge dal capture pre-revoca — mai cached); un reader fresco over the SAME dataDir re-deriva la revoca (nessuna resurrezione)", async () => {
  await main();
});
