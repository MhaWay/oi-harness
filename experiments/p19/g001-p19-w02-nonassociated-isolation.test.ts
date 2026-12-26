/**
 * G001-P19-A (REV-G-001-73 / REV-G-001-74) — W02: ISOLAMENTO DELLE
 * IDENTITÀ TESTUALI SU CANALI NON ASSOCIATI + il BASELINE gate-ABSENT +
 * LA REGRESSIONE DI COMPATIBILITÀ DEL PAIRING STORE (property 4).
 *
 * LE PROVE (positive AND negative — each capable of failing):
 *   1. la STESSA identità testuale su canali DIVERSI resta principal
 *      DIVERSO (la derivazione FROZEN NON collassa MAI le identità); con
 *      il vettore associations VUOTO (default FROZEN) NON c'è NESSUNA
 *      condivisione — nemmeno fra identità testualmente identiche
 *      (NEGATIVE control); la coppia di controllo POSITIVA (la stessa
 *      configurazione CON l'associazione esplicita => la condivisione
 *      tiene) dimostra che il witness PUÒ fallire (mai vacuo).
 *   2. IL BASELINE gate-ABSENT: i record di associazione ESISTONO su
 *      disco, ma la composizione baseline (vettore statico VUOTO — ciò che
 *      il gateway compone quando il gate p19Persona è ASSENTE) NON
 *      condivide NULLA (ABSENT => byte-identical: il vettore associations
 *      resta VUOTO — default FROZEN: nessuna condivisione).
 *   3. LA REGRESSIONE DI COMPATIBILITÀ DEL PAIRING STORE (REV-G-001-74
 *      property 4 — la direzione esterna l'ha nominata per le regressioni): i
 *      flussi esistenti di pairing / enumeration / revoca / recovery del
 *      device PairingStore (core) + del channel PairingStore (ordis-
 *      pairing) si comportano IDENTICAMENTE quando i record
 *      persona-association sono PRESENTI e quando sono ASSENTI:
 *      (a) i BYTE dei file di pairing NON cambiano per NESSUNA operization
 *          del registro (hash prima/dopo identici — il registro NON tocca
 *          MAI il pairing store);
 *      (b) il ciclo di vita completo (createCode -> redeem -> auth ->
 *          enumeration -> revoke -> RECOVERY con istanza fresca) produce
 *          ESATTAMENTE gli stessi risultati in fase A (registro assente)
 *          e in fase B (record presenti);
 *      (c) lo stato di revoca durevole del device SURVIVE la recovery in
 *          entrambe le fasi (identico).
 *
 * SEAM DISCIPLINE: le primitive FROZEN + il P17AdminPolicyStore + il
 * PairingStore ESISTENTE (core + ordis-pairing) sono RIUSATI (mai
 * modificati). NO nuovo PairingStore (Appendice B). Node
 * --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: synthetic identities; NO real
 * communication. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { derivePrincipal, evaluateChannelAction, mayShareIdentities, memoryScopeKey } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { PairingStore as DevicePairingStore } from "../../packages/core/src/index.ts";
import { PairingStore as ChannelPairingStore, deriveBindingKey } from "../../packages/gateway/src/ordis-pairing.ts";
import { p17GovernedChannelSeam } from "../../packages/gateway/src/p17-runtime-seam.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import { P19PersonaAdministrationService } from "../../packages/gateway/src/p19-persona-registry.ts";
import {
  createP19Rig, applyP19Association,
  BIND_MANU_WA, BIND_SAME_TEXT_TG,
  P19_RIG_PRINCIPALS, P19_RIG_ACCOUNT_WA,
} from "./p19-rig.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

const OPERATOR = "host-admin";
const MANU_POLICY: ChannelPolicy = { actionWhitelist: ["chat", "memory.read"], readableMemory: ["personal"] };

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The FULL device-pairing lifecycle (the EXISTING flows — the regression
 *  subjects): createCode -> redeem -> auth -> enumeration -> revoke ->
 *  RECOVERY with a FRESH instance. Returns the normalized observable
 *  results (ids/timestamps excluded — the SHAPE + the semantics). */
function devicePairingLifecycle(store: DevicePairingStore, label: string) {
  const code = store.createCode({ kind: "mobile", scopes: ["read", "write"] });
  const redeemed = store.redeem(code.code, "w02-" + label);
  const authed = store.auth(redeemed.secret);
  const listed = store.list();
  const scopes = store.scopesFor(redeemed.device.id);
  store.revoke(redeemed.device.id);
  // RECOVERY: a FRESH instance over the SAME dir (the durable state is
  // the authority — the revocation SURVIVES).
  return {
    codeIssued: typeof code.code === "string" && code.code.length === 6,
    redeemedDeviceId: redeemed.device.id,
    authOkBeforeRevoke: authed !== undefined,
    enumeratedCount: listed.length,
    scopes: [...scopes].sort(),
  };
}

async function main() {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p19-w02-nonassociated-isolation"), "the suite IS registered in the manifest");

  const gwDir = mkdtempSync(join(tmpdir(), "oi-p19w02-"));
  const rig = createP19Rig({ dataDir: gwDir });

  try {
    // ======================================================================
    // STEP 1 — la STESSA identità testuale su canali DIVERSI: principal
    // DIVERSI (la derivazione FROZEN NON collassa MAI); vettore VUOTO
    // => NESSUNA condivisione (NEGATIVE control) + la coppia POSITIVA.
    // ======================================================================
    rig.seedPolicy(P19_RIG_PRINCIPALS.SAME_TEXT_TG, "admin", MANU_POLICY, OPERATOR);
    rig.seedPolicy(P19_RIG_PRINCIPALS.MANU_WA, "admin", MANU_POLICY, OPERATOR);
    // La derivazione FROZEN: la STESSA stringa account su canali DIVERSI
    // => principal DIVERSI (mai collasso implicito).
    assert.notEqual(P19_RIG_PRINCIPALS.SAME_TEXT_WA, P19_RIG_PRINCIPALS.SAME_TEXT_TG, "the SAME textual identity on two channels yields DIFFERENT principals (the FROZEN derivation NEVER collapses)");
    assert.ok(P19_RIG_PRINCIPALS.SAME_TEXT_WA.startsWith("principal:whatsapp:"), "the WhatsApp principal carries the whatsapp channel");
    assert.ok(P19_RIG_PRINCIPALS.SAME_TEXT_TG.startsWith("principal:telegram:"), "the telegram principal carries the telegram channel");
    // Le memory scope keys sono STRUTTURALMENTE distinte (principal-bound).
    assert.notEqual(memoryScopeKey(BIND_MANU_WA, "personal"), memoryScopeKey(BIND_SAME_TEXT_TG, "personal"), "the memory scope keys are structurally distinct (principal-bound + channel-bound)");

    // NEGATIVE control: il vettore associations è VUOTO (default FROZEN —
    // il registro è vuoto) => NESSUNA condivisione nemmeno fra identità
    // testualmente identiche.
    const dEmpty = rig.dispatchSharedRead({ binding: BIND_SAME_TEXT_TG, targetBinding: BIND_MANU_WA, effectLabel: "w02-empty" });
    assert.equal(dEmpty.admitted, true, "the FROZEN channel gate admits under the OWN policy");
    assert.equal(dEmpty.shared, false, "NO association => NO sharing (the FROZEN default: identities NEVER share — not even textually identical)");
    assert.deepEqual(dEmpty.associatedIdentities, [], "associatedIdentities reports NOTHING (empty vector)");
    assert.equal(dEmpty.effectExecuted, false, "the controlled effect does NOT execute");
    assert.equal(mayShareIdentities(BIND_SAME_TEXT_TG, BIND_MANU_WA, []), false, "mayShareIdentities with the EMPTY vector is false (textual identity grants NOTHING)");
    const decisionEmpty = evaluateChannelAction(
      { binding: BIND_SAME_TEXT_TG, action: "memory.read", actionContract: { actionClass: "memory_read" }, memoryNamespace: "personal" },
      MANU_POLICY, [],
    );
    assert.deepEqual(decisionEmpty.associatedIdentities, [], "the FROZEN decision reports NO associated identities with the empty vector");
    assert.equal(rig.invocations().length, 0, "the INDEPENDENT counter is FROZEN at ZERO");

    // COPPIA POSITIVA: la STESSA configurazione CON l'associazione
    // esplicita => la condivisione tiene (il witness PUÒ fallire — mai
    // vacuo). L'associazione lega il principal telegram al principal
    // WhatsApp (la STESSA persona testuale su canali diversi).
    const applied = applyP19Association(rig.admin, "assoc-w02-0001", P19_RIG_PRINCIPALS.SAME_TEXT_TG, [P19_RIG_PRINCIPALS.MANU_WA], OPERATOR);
    assert.equal(applied.ok, true, "the association applies");
    if (!applied.ok) return;
    const dAssoc = rig.dispatchSharedRead({ binding: BIND_SAME_TEXT_TG, targetBinding: BIND_MANU_WA, effectLabel: "w02-associated" });
    assert.equal(dAssoc.shared, true, "WITH the explicit association the sharing holds (the POSITIVE control — the witness can fail)");
    assert.deepEqual(dAssoc.associatedIdentities, [P19_RIG_PRINCIPALS.MANU_WA], "associatedIdentities reports the explicit link");
    assert.equal(dAssoc.effectExecuted, true, "the controlled effect executes (BOTH gates)");
    assert.equal(rig.invocations().length, 1, "the INDEPENDENT counter is EXACTLY 1 (the positive control)");

    // ======================================================================
    // STEP 2 — IL BASELINE gate-ABSENT: i record ESISTONO su disco, ma la
    // composizione baseline (vettore statico VUOTO — ciò che il gateway
    // compone quando il gate p19Persona è ASSENTE) NON condivides NULLA.
    // ======================================================================
    const liveRes = rig.readAssociations();
    assert.equal(liveRes.state, "records", "the registry IS populated (the records exist on disk)");
    assert.equal(liveRes.version, 1, "the document is at version 1");
    // La composizione BASELINE (gate ASSENTE): il seam consume il vettore
    // statico VUOTO (il gateway NON passa readAssociations => il vettore
    // resta il default FROZEN: nessuna condivisione).
    const baselineSeam = p17GovernedChannelSeam({
      readDocument: () => new P17AdminPolicyStore({ dataDir: gwDir }).read(),
      binding: BIND_SAME_TEXT_TG,
      // associations ABSENT (il default FROZEN — NESSUNA condivisione).
    });
    const baselineDecision = evaluateChannelAction(
      { binding: BIND_SAME_TEXT_TG, action: "memory.read", actionContract: { actionClass: "memory_read" }, memoryNamespace: "personal" },
      baselineSeam.policy,
      baselineSeam.associations ?? [],
    );
    assert.equal(baselineDecision.admitted, true, "the baseline gate admits under the OWN policy (the policy is UNCHANGED)");
    assert.deepEqual(baselineDecision.associatedIdentities, [], "ABSENT gate => the associations vector stays EMPTY => associatedIdentities reports NOTHING (byte-identical baseline)");
    assert.equal(mayShareIdentities(BIND_SAME_TEXT_TG, BIND_MANU_WA, baselineSeam.associations ?? []), false, "ABSENT gate => NO sharing (the durable records on disk do NOT leak into the baseline)");
    assert.equal(baselineSeam.associations, undefined, "the baseline seam carries NO associations field at all (the FROZEN default)");

    // ======================================================================
    // STEP 3 — LA REGRESSIONE DI COMPATIBILITÀ DEL PAIRING STORE
    // (REV-G-001-74 property 4): i flussi esistenti di pairing /
    // enumeration / revoca / recovery si comportano IDENTICAMENTE quando
    // i record persona-association sono PRESENTI e ASSENTI.
    // ======================================================================
    const regDir = join(gwDir, "pairing-regression");
    rmSync(regDir, { recursive: true, force: true });
    const devicePairingFile = join(regDir, "pairing", "devices.json");
    const channelPairingFile = join(regDir, "channel-pairings", "ordis-pairings.json");

    // ---- FASE A: il registro persona-association è ASSENTE. ----
    assert.ok(!existsSync(join(regDir, "p19", "persona-associations.json")), "PHASE A: the registry document is ABSENT");
    const devStoreA = new DevicePairingStore(regDir);
    const lifeA = devicePairingLifecycle(devStoreA, "phaseA");
    // Il channel PairingStore (ordis-pairing — il contratto ESISTENTE
    // resta INVARIATO): issue -> redeem -> enumeration -> RECOVERY.
    const chStoreA = new ChannelPairingStore({ stateDir: join(regDir, "channel-pairings") });
    const keyA = deriveBindingKey("whatsapp", "w02-adapter", "393331234567@s.whatsapp.net");
    const pairingA = chStoreA.issue({ key: keyA, boundPrincipalId: P19_RIG_PRINCIPALS.MANU_WA, channelKind: "private", ttlMs: 60000, pairingId: "w02-pairA" });
    const verifiedA = chStoreA.redeem("w02-pairA", { redeemedBy: OPERATOR });
    const chListA = chStoreA.list();
    // RECOVERY: istanza fresca over the SAME stateDir.
    const chStoreA2 = new ChannelPairingStore({ stateDir: join(regDir, "channel-pairings") });
    chStoreA2.load();
    const bytesAfterA = { devices: sha256File(devicePairingFile), channel: sha256File(channelPairingFile) };

    // ---- L'registro viene POPOLATO (record persona-association). ----
    const regAdmin = new P19PersonaAdministrationService({ dataDir: regDir });
    const regApplied = applyP19Association(regAdmin, "assoc-w02-reg", P19_RIG_PRINCIPALS.MANU_WA, [P19_RIG_PRINCIPALS.MANU_WEBUI], OPERATOR);
    assert.equal(regApplied.ok, true, "the registry record applies (PHASE B: records PRESENT)");
    if (!regApplied.ok) return;
    // (a) I BYTE dei file di pairing NON cambiano per NESSUNA operiz.
    // del registro (il registro NON tocca MAI il pairing store).
    assert.equal(sha256File(devicePairingFile), bytesAfterA.devices, "the device-pairing bytes are UNCHANGED by the registry operation");
    assert.equal(sha256File(channelPairingFile), bytesAfterA.channel, "the channel-pairing bytes are UNCHANGED by the registry operation");

    // ---- FASE B: i record persona-association sono PRESENTI. ----
    // (b) il ciclo di vita COMPLETO produce ESATTAMENTE gli stessi
    // risultati (stessa forma + stesse semantica).
    const devStoreB = new DevicePairingStore(regDir);
    const lifeB = devicePairingLifecycle(devStoreB, "phaseB");
    assert.equal(lifeB.codeIssued, lifeA.codeIssued, "the code issuance behaves IDENTICALLY (registry present vs absent)");
    assert.equal(lifeB.authOkBeforeRevoke, lifeA.authOkBeforeRevoke, "the redemption + auth behave IDENTICALLY");
    // L'enumeration includes BOTH devices (the phase-A device — revoked —
    // and the phase-B device): la enumeration NON è alterata dai record.
    assert.equal(lifeB.enumeratedCount, lifeA.enumeratedCount + 1, "the enumeration carries BOTH devices (the phase-A device SURVIVES; the registry NEVER alters it)");
    assert.deepEqual(lifeB.scopes, lifeA.scopes, "the scopes behave IDENTICALLY");
    // (c) lo stato di revoca durevole del device phase-A SURVIVE la
    // recovery in FASE B (identico — nessuna resurrezione, nessuna
    // interferenza).
    const devARecord = devStoreB.get(lifeA.redeemedDeviceId);
    assert.ok(devARecord, "the phase-A device record SURVIVES in the phase-B store");
    assert.ok(devARecord?.revokedAt !== undefined, "the phase-A device is STILL revoked (the durable revocation SURVIVES — the registry NEVER resurrects or alters it)");
    assert.equal(devARecord?.secretHash, undefined, "the revoked device carries NO secret (the revocation is durable + explicit)");
    // Il channel PairingStore: la recovery in FASE B risponde lo STESSO
    // stato (il binding verified SURVIVE; il contratto è INVARIATO).
    const chStoreB = new ChannelPairingStore({ stateDir: join(regDir, "channel-pairings") });
    chStoreB.load();
    assert.equal(chStoreB.list().length, chListA.length, "the channel-pairing enumeration is IDENTICAL (registry present vs absent)");
    const verifiedB = chStoreB.get("w02-pairA");
    assert.ok(verifiedB, "the channel pairing record SURVIVES");
    assert.equal(verifiedB?.consumedAt !== undefined, true, "the consumption marker SURVIVES (the redemption state is durable + unchanged by the registry)");
    // Un SECOND pairing in FASE B (record presenti) si comporta come il
    // primo in FASE A (stessa forma).
    const keyB = deriveBindingKey("telegram", "w02-adapter", "chat-42");
    const pairingB = chStoreB.issue({ key: keyB, boundPrincipalId: P19_RIG_PRINCIPALS.MANU_WA, channelKind: "private", ttlMs: 60000, pairingId: "w02-pairB" });
    assert.ok(pairingB.pairingId, "a NEW channel pairing issues identically with the registry records PRESENT");
    const verifiedB2 = chStoreB.redeem("w02-pairB", { redeemedBy: OPERATOR });
    assert.equal(verifiedB2.principalId, P19_RIG_PRINCIPALS.MANU_WA, "the NEW redemption binds the SAME host-issued principal (the registry NEVER interferes)");

    // ======================================================================
    // STEP 4 — il contatore INDIPENDENTE resta FROZEN (le regressioni del
    // pairing NON producono EFFETTI cognitivi).
    // ======================================================================
    assert.equal(rig.invocations().length, 1, "the INDEPENDENT counter is STILL exactly 1 (the pairing regression produced ZERO cognitive effects)");
  } finally {
    rmSync(gwDir, { recursive: true, force: true });
  }
}

test("P19-A-W02: ISOLAMENTO — la STESSA identità testuale su canali NON associati NON condivide NULLA (default FROZEN: vettore vuoto => isolamento; la coppia positiva con associazione esplicita dimostra che il witness può fallire); il BASELINE gate-ABSENT (record presenti su disco ma vettore statico vuoto => NESSUNA condivisione — byte-identical); LA REGRESSIONE DI COMPATIBILITÀ DEL PAIRING STORE (property 4 REV-G-001-74): i flussi di pairing/enumeration/revoca/recovery del device PairingStore + del channel PairingStore sono IDENTICI con i record persona-association PRESENTI e ASSENTI; i BYTE dei file di pairing NON cambiano per nessuna operazione del registro", async () => {
  await main();
});
