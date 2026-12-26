/**
 * G001-P19-A (REV-G-001-73 / REV-G-001-74) — REGRESSIONE DI
 * COMPATIBILITÀ DEL PAIRING STORE (property 4): i flussi ESISTENTI di
 * device-pairing / enumeration / revoca / recovery si comportano
 * IDENTICAMENTE quando i record persona-association sono PRESENTI e
 * quando sono ASSENTI.
 *
 * LE PROVE (positive AND negative — each capable of failing):
 *   1. FASE A (registro ASSENTE): il ciclo di vita COMPLETO del device
 *      PairingStore (createCode -> redeem -> auth -> list -> scopesFor
 *      -> revoke -> RECOVERY con istanza fresca) + il ciclo di vita del
 *      channel PairingStore (issue -> redeem -> list -> get -> binding
 *      revoke -> RECOVERY + double-redeem refusals) => i risultati
 *      NORMALIZZATI (resultsA) + gli hash sha256 dei file di pairing.
 *   2. FASE B (record PRESENTI): il registro viene POPOLATO nel STESSO
 *      dataDir (record persona-association duraturi) => lo STESSO ciclo
 *      di vita (in subdirectory fresche) produce ESATTAMENTE gli stessi
 *      risultati normalizzati (deepEqual resultsA/resultsB — la forma e
 *      le semantica sono IDENTICHE).
 *   3. BYTE-STABILITY: NESSUNA operazione del registro ALTERA i byte
 *      dei file di pairing (sha256 prima/dopo identici — il registro
 *      NON tocca MAI il pairing store; il contratto di ordis-pairing.ts
 *      resta INVARIATO).
 *   4. REVOCATION DURATURE IDENTICA: lo stato di revoca durevole del
 *      device SURVIVE la recovery in ENTRAMBE le fasi (revokedAt
 *      presente, secret rimosso, auth rifiutata) e la revoca del
 *      binding channel è TERMINALE in ENTRAMBE le fasi (il re-redeem
 *      della STESSA chiave è rifiutato con la STESSA refusal; il
 *      re-redeem di un pairing CONSUMATO è rifiutato — replay refusal).
 *   5. Il contatore INDIPENDENTE resta FROZEN a ZERO (le regressioni del
 *      pairing NON producono EFFETTI cognitivi).
 *
 * REUSE: i PairingStore ESISTENTI (core PairingStore + gateway
 * ordis-pairing PairingStore) sono RIUSATI read-only (NON modificati —
 * NO nuovo PairingStore, Appendice B). Node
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
import { PairingStore as DevicePairingStore } from "../../packages/core/src/index.ts";
import { PairingStore as ChannelPairingStore, deriveBindingKey, OrdisPairingRefusalError } from "../../packages/gateway/src/ordis-pairing.ts";
import { createP19Rig, applyP19Association, P19_RIG_PRINCIPALS, P19_RIG_ACCOUNT_WA } from "./p19-rig.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

const OPERATOR = "host-admin";

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The FULL device-pairing lifecycle (the EXISTING flow — the regression
 *  subject): createCode -> redeem -> auth -> enumeration -> scopesFor ->
 *  revoke -> RECOVERY with a FRESH instance. Returns the NORMALIZED
 *  observable results (ids/timestamps/codes excluded — the SHAPE + the
 *  semantics). */
function devicePairingLifecycle(dir: string) {
  const store = new DevicePairingStore(dir);
  const code = store.createCode({ kind: "mobile", scopes: ["read", "write"] });
  const redeemed = store.redeem(code.code, "p19c");
  const authed = store.auth(redeemed.secret);
  const listed = store.list();
  const scopes = [...store.scopesFor(redeemed.device.id)].sort();
  store.revoke(redeemed.device.id);
  // RECOVERY: a FRESH instance over the SAME dir (the durable state is
  // the authority — the revocation SURVIVES; no resurrection).
  const recovered = new DevicePairingStore(dir);
  const rec = recovered.get(redeemed.device.id);
  return {
    codeIssued: typeof code.code === "string" && code.code.length === 6,
    authOkBeforeRevoke: authed !== undefined,
    enumeratedCount: listed.length,
    scopes,
    revokedAfterRecovery: rec !== undefined && rec.revokedAt !== undefined,
    secretGoneAfterRecovery: rec !== undefined && rec.secretHash === undefined,
    authAfterRevoke: recovered.auth(redeemed.secret) !== undefined,
  };
}

/** The FULL channel-pairing lifecycle (the EXISTING flow — the
 *  regression subject; ordis-pairing.ts is REUSED read-only): issue ->
 *  redeem -> enumeration -> get -> binding revoke -> RECOVERY + the
 *  double-redeem refusals (the consumed replay + the revoked-key
 *  re-bind). */
function channelPairingLifecycle(stateDir: string, pairingId: string, principalId: string) {
  const store = new ChannelPairingStore({ stateDir });
  const key = deriveBindingKey("whatsapp", "p19c-adapter", P19_RIG_ACCOUNT_WA);
  store.issue({ key, boundPrincipalId: principalId, channelKind: "private", ttlMs: 60000, pairingId });
  const verified = store.redeem(pairingId, { redeemedBy: OPERATOR });
  const listed = store.list();
  const got = store.get(pairingId);
  // BINDING REVOCATION (terminal).
  store.bindingStore.revoke(key.canonical, { revokedBy: OPERATOR });
  // RECOVERY: a FRESH instance over the SAME stateDir.
  const recovered = new ChannelPairingStore({ stateDir });
  recovered.load();
  const recBinding = recovered.bindingStore.get(key.canonical);
  // Refusal 1: the CONSUMED pairing is NEVER replayable.
  let replayRefused = false;
  try {
    recovered.redeem(pairingId, { redeemedBy: OPERATOR });
  } catch (err) {
    replayRefused = err instanceof OrdisPairingRefusalError && /already consumed/.test(String(err instanceof Error ? err.message : err));
  }
  // Refusal 2: a NEW pairing for the SAME (revoked) key is NEVER
  // re-bound (revocation is terminal).
  let rebindRefused = false;
  try {
    const p2 = recovered.issue({ key, boundPrincipalId: principalId, channelKind: "private", ttlMs: 60000, pairingId: pairingId + "-2" });
    recovered.redeem(p2.pairingId, { redeemedBy: OPERATOR });
  } catch (err) {
    rebindRefused = err instanceof OrdisPairingRefusalError && /REVOKED/.test(String(err instanceof Error ? err.message : err));
  }
  return {
    redeemedPrincipal: verified.principalId,
    enumeratedCount: listed.length,
    pairingEnumerated: got !== null,
    consumedMarker: got !== null && got.consumedAt !== undefined,
    bindingStateAfterRevoke: recBinding !== null ? recBinding.state : "missing",
    replayRefused,
    rebindRefused,
  };
}

async function main() {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p19-pairing-compat-regression"), "the suite IS registered in the manifest");

  const root = mkdtempSync(join(tmpdir(), "oi-p19pairc-"));

  try {
    // ======================================================================
    // FASE A — il registro persona-association è ASSENTE: il ciclo di
    // vita COMPLETO (device + channel) produce i risultati NORMALIZZATI
    // di riferimento + gli hash dei file di pairing.
    // ======================================================================
    assert.ok(!existsSync(join(root, "p19", "persona-associations.json")), "PHASE A: the registry document is ABSENT");
    const devFileA = join(root, "devA", "pairing", "devices.json");
    const chanFileA = join(root, "chanA", "ordis-pairings.json");
    const devA = devicePairingLifecycle(join(root, "devA"));
    const chanA = channelPairingLifecycle(join(root, "chanA"), "p19c-pairA", P19_RIG_PRINCIPALS.MANU_WA);
    const devHashA = sha256File(devFileA);
    const chanHashA = sha256File(chanFileA);

    // ======================================================================
    // FASE B — il registro viene POPOLATO nel STESSO dataDir (record
    // persona-association duraturi). (3) BYTE-STABILITY: NESSUNA
    // operazione del registro ha ALTERATO i byte dei file di pairing.
    // ======================================================================
    const rig = createP19Rig({ dataDir: root });
    const applied = applyP19Association(rig.admin, "assoc-p19c-0001", P19_RIG_PRINCIPALS.MANU_WA, [P19_RIG_PRINCIPALS.MANU_WEBUI], OPERATOR);
    assert.equal(applied.ok, true, "the registry record applies (PHASE B: records PRESENT)");
    if (!applied.ok) return;
    assert.ok(existsSync(join(root, "p19", "persona-associations.json")), "the registry document EXISTS on disk (durable)");
    assert.equal(sha256File(devFileA), devHashA, "the device-pairing bytes are UNCHANGED by the registry operation");
    assert.equal(sha256File(chanFileA), chanHashA, "the channel-pairing bytes are UNCHANGED by the registry operation");

    // ======================================================================
    // FASE B — lo STESSO ciclo di vita (record PRESENTI): risultati
    // NORMALIZZATI IDENTICI alla fase A (stessa forma + stesse semantica).
    // ======================================================================
    const devB = devicePairingLifecycle(join(root, "devB"));
    const chanB = channelPairingLifecycle(join(root, "chanB"), "p19c-pairB", P19_RIG_PRINCIPALS.MANU_WA);
    // (2) I risultati sono IDENTICI (il witness PUÒ fallire: una
    // interferenza del registro con i flussi di pairing fallirebbe qui).
    assert.deepEqual(devB, devA, "the device-pairing lifecycle behaves IDENTICALLY (registry present vs absent — same shape, same semantics)");
    assert.deepEqual(chanB, chanA, "the channel-pairing lifecycle behaves IDENTICALLY (registry present vs absent — same shape, same semantics)");
    // (4) La revoca durevole del device SURVIVE la recovery in ENTRAMBE
    // le fasi (identica — nessuna resurrezione, nessuna interferenza).
    assert.equal(devB.revokedAfterRecovery, true, "the device revocation SURVIVES the recovery with the records PRESENT (no resurrection)");
    assert.equal(devA.revokedAfterRecovery, true, "the device revocation SURVIVES the recovery with the records ABSENT (baseline unchanged)");
    assert.equal(devB.authAfterRevoke, false, "the revoked device's secret NEVER authenticates after recovery (BOTH phases)");
    assert.equal(devA.authAfterRevoke, false, "the revoked device's secret NEVER authenticates after recovery (baseline phase)");
    // La revoca del binding channel è TERMINALE in ENTRAMBE le fasi.
    assert.equal(chanB.bindingStateAfterRevoke, "revoked", "the channel binding is REVOKED after recovery (PHASE B — terminal)");
    assert.equal(chanA.bindingStateAfterRevoke, "revoked", "the channel binding is REVOKED after recovery (PHASE A — terminal)");
    assert.equal(chanB.replayRefused, true, "the consumed pairing is NEVER replayable (PHASE B)");
    assert.equal(chanA.replayRefused, true, "the consumed pairing is NEVER replayable (PHASE A)");
    assert.equal(chanB.rebindRefused, true, "the revoked key is NEVER re-bound (PHASE B — revocation terminal)");
    assert.equal(chanA.rebindRefused, true, "the revoked key is NEVER re-bound (PHASE A — revocation terminal)");
    // Una SECONDА operazione del registro (record PRESENTI) NON tocca i
    // byte di pairing (ulteriore byte-stability).
    const again = applyP19Association(rig.admin, "assoc-p19c-0002", P19_RIG_PRINCIPALS.MANU_WEBUI, [P19_RIG_PRINCIPALS.MANU_WA], OPERATOR);
    assert.equal(again.ok, true, "a SECOND registry record applies");
    if (!again.ok) return;
    assert.equal(sha256File(devFileA), devHashA, "the device-pairing bytes are STILL unchanged after a SECOND registry operation");
    assert.equal(sha256File(chanFileA), chanHashA, "the channel-pairing bytes are STILL unchanged after a SECOND registry operation");

    // ======================================================================
    // (5) Il contatore INDIPENDENTE resta FROZEN a ZERO (le regressioni
    // del pairing NON producono EFFETTI cognitivi).
    // ======================================================================
    assert.equal(rig.invocations().length, 0, "the INDEPENDENT counter is FROZEN at ZERO (the pairing regression produced ZERO cognitive effects)");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("P19-A-PAIRING-COMPAT: REGRESSIONE DI COMPATIBILITÀ DEL PAIRING STORE (property 4 REV-G-001-74) — i flussi ESISTENTI di device-pairing/enumeration/revoca/recovery (core PairingStore) + channel-pairing (issue->redeem->binding revoke->recovery + double-redeem refusals) si comportano IDENTICAMENTE (risultati normalizzati deepEqual) quando i record persona-association sono PRESENTI e ASSENTI; i BYTE dei file di pairing NON cambiano per NESSUNA operazione del registro (sha256 prima/dopo identici — ordis-pairing.ts reusato read-only, contratto INVARIATO); la revoca durevole del device SURVIVE la recovery in entrambe le fasi e la revoca del binding è TERMINALE in entrambe le fasi (replay + re-bind refusals identici)", async () => {
  await main();
});
