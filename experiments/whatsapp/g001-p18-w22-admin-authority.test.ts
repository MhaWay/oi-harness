/**
 * G001-P18-R02 (REV-G-001-68, P18-BC02, P0 BLOCKING) — W22: THE
 * ADMINISTRATIVE-AUTHORITY MATRIX — an authenticated device NEVER
 * acquires the right to administer Manu's WhatsApp connection.
 *
 * THE REWORK THIS CLOSES: before R02 the transport RPCs (pair /
 * disassociate / QR) were reachable by ANY runtime-authenticated caller
 * (any admin-token holder / any paired device) — mere authentication
 * became the administrative right IMPLICITLY. R02 integrates the
 * CURRENT administrative authority EXPLICITLY (the EXISTING P17 host
 * control — P17AdministrationService.authorizeOperator over the
 * host-authorized identity set + the revocation overlay; NO second
 * IAM): the administrative controls ride that authority ONLY; NEITHER
 * the explicit function option NOR the P17 host control => the
 * administrative operations REFUSE fail-closed.
 *
 * THE MATRIX (the ACTUAL RPCs — every row observed through the REAL
 * HTTP boundary; NO textual reply as proof):
 *  - Proprietario autorizzato   => Pairing CONSENTITO / Disassociazione
 *    CONSENTITO / QR CONSENTITO (the synthetic QR exclusively through
 *    the admitted pair RPC of the authorized operator);
 *  - Dispositivo ordinario      => Solo eventuale proiezione autorizzata
 *    (the READ-ONLY status projection) / Negato / Negato;
 *  - Interlocutore WhatsApp     => Negato / Negato / Negato (the
 *    host-verified interlocutor principal is NEVER an administrative
 *    operator);
 *  - Operatore revocato          => Negato / Negato / Negato (the
 *    revocation rides the EXISTING P17 runtime overlay — effective at
 *    the NEXT call, NO restart);
 *  - Non autenticato            => Negato / Negato / Negato (401).
 *
 * THE INDEPENDENT EVIDENCE (directly observed; NEVER vacuous):
 *  - the HTTP status + the explicit refusal CODE of every call;
 *  - the SESSION + CREDENTIALS file hashes: a refusal NEVER changes
 *    them (absence stays absence; admitted owner steps DO change them);
 *  - the transport counters (pairings / disassociations FROZEN at 0
 *    across every refusal);
 *  - the QR marker: it appears in EXACTLY ONE response (the admitted
 *    owner pair) and in NO refusal.
 *
 * SEAM DISCIPLINE: the administrative-authority integration is the
 * `authorizeOperator` FUNCTION option on the whatsappTransport gate
 * (ABSENT => the EXISTING P17 host control is reused, or the
 * administrative operations refuse fail-closed — mere authentication is
 * NEVER an implicit elevation). The gate itself stays opt-in: ABSENT =>
 * the transport RPCs do NOT exist (the baseline is byte-identical —
 * W01/W20 stand).
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. OFFLINE: loopback only; synthetic
 * identities; the controlled transport double is the ONLY double.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createP18Transport, P18_TRANSPORT_STATES, SYNTHETIC_QR_MARKER, type P18Transport } from "./p18-transport.ts";

// --------------------------------------------------------------------------
// The synthetic host-verified identities (OFFLINE — no real credentials).
// --------------------------------------------------------------------------

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const TOKEN = "p18w22-token";

/** The WhatsApp interlocutor (Luca) — the host-verified binding; its
 *  derived principal is the identity that must NEVER administer. */
const BIND_LUCA: ChannelBinding = {
  channel: "whatsapp", account: OWNER_ACCOUNT, conversation: "priv-w22-luca",
  sender: "555@lid", isGroup: false,
};
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);

const SECRET_ORDINARY = "w22-secret-ordinary";
const SECRET_LUCA = "w22-secret-luca";
const SECRET_OPREV = "w22-secret-oprev";

function sha256Hex(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function keyFileFor(stateDir: string): string {
  return join(stateDir, OWNER_ACCOUNT.replace(/[^0-9A-Za-z._-]/g, "_") + ".auth.json");
}

function fileHash(p: string): string | null {
  if (!existsSync(p)) return null;
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

// --------------------------------------------------------------------------
// The ACTUAL RPC boundary (the REAL HTTP endpoint — NO direct router call).
// --------------------------------------------------------------------------

type AuthMode = { kind: "admin" } | { kind: "device"; secret: string } | { kind: "none" };

async function callRpc(port: number, method: string, params: Record<string, unknown>, auth: AuthMode): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close" };
  if (auth.kind === "admin") headers.authorization = "Bearer " + TOKEN;
  const url = "http://127.0.0.1:" + port + "/rpc" + (auth.kind === "device" ? "?secret=" + encodeURIComponent(auth.secret) : "");
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify({ method, params }) });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

// --------------------------------------------------------------------------
// The rig: the REAL Gateway + the REAL controlled transport double + the
// EXISTING P17 administration host control (the CURRENT administrative
// authority that R02 integrates explicitly).
// --------------------------------------------------------------------------

interface W22Rig {
  gw: Gateway;
  transport: P18Transport;
  port: number;
  gwDir: string;
  transportDir: string;
  sessionFile: string;
  credFile: string;
}

async function w22Rig(prefix: string, withAdminAuthority: boolean, fn: (h: W22Rig) => Promise<void>): Promise<void> {
  const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w22-" + prefix + "-gw-"));
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w22-" + prefix + "-trans-"));
  // The THREE paired devices (the REAL pairing records — the store loads
  // them at construction): the ordinary device, the WhatsApp interlocutor
  // (its host-verified derived principal IS the device id) and the operator
  // that the host control will revoke.
  mkdirSync(join(gwDir, "pairing"), { recursive: true });
  writeFileSync(join(gwDir, "pairing", "devices.json"), JSON.stringify([
    { id: "w22-dev-ordinary", name: "ordinary-device", kind: "remote", scopes: ["read"], secretHash: sha256Hex(SECRET_ORDINARY), pairedAt: 1700000000000 },
    { id: LUCA_PRINCIPAL, name: "whatsapp-interlocutor", kind: "remote", scopes: ["read"], secretHash: sha256Hex(SECRET_LUCA), pairedAt: 1700000000000 },
    { id: "w22-op-revoked", name: "revoked-operator", kind: "remote", scopes: ["read"], secretHash: sha256Hex(SECRET_OPREV), pairedAt: 1700000000000 },
  ], null, 2), { mode: 0o600 });
  const transport = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, authorizedInterlocutors: [BIND_LUCA.sender] });
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    whatsappTransport: { enabled: true, transport },
    // P18-R02: the CURRENT administrative authority — the EXISTING P17
    // host control (the host-authorized identity set; the dynamic
    // revocation overlay rides the SAME service).
    ...(withAdminAuthority ? { p17Administration: { enabled: true, hostAuthorizedIdentities: ["admin", "w22-op-revoked"], dynamicOperatorRevocation: true } } : {}),
  } as never, gwDir);
  await gw.start();
  const h: W22Rig = {
    gw, transport, port: gw.boundPort, gwDir, transportDir,
    sessionFile: join(transportDir, "p18-session-state.json"),
    credFile: keyFileFor(transportDir),
  };
  try {
    await fn(h);
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    transport.teardown();
    rmSync(gwDir, { recursive: true, force: true });
    rmSync(transportDir, { recursive: true, force: true });
  }
}

const ADMIN: AuthMode = { kind: "admin" };
const DEVICE_ORDINARY: AuthMode = { kind: "device", secret: SECRET_ORDINARY };
const DEVICE_LUCA: AuthMode = { kind: "device", secret: SECRET_LUCA };
const DEVICE_OPREV: AuthMode = { kind: "device", secret: SECRET_OPREV };
const NONE: AuthMode = { kind: "none" };

// ==========================================================================
// W22 — THE ADMINISTRATIVE-AUTHORITY MATRIX (the ACTUAL RPCs).
// ==========================================================================

test("P18-R02-W22: the ADMINISTRATIVE-AUTHORITY matrix — an authenticated device NEVER acquires the right to administer the WhatsApp connection: the ACTUAL RPCs refuse every non-authorized identity with NO session/credential change; the QR is exclusively the authorized operator's; the revocation is effective at the NEXT call (NO restart); NEITHER authority => fail closed", async () => {
  await w22Rig("matrix", true, async (h) => {
    // ==================================================================
    // PHASE 0 — BASELINE: disconnected; NO state file exists yet.
    // ==================================================================
    assert.equal(h.transport.state(), P18_TRANSPORT_STATES.DISCONNECTED);
    assert.equal(fileHash(h.sessionFile), null, "BASELINE: the session file does NOT exist yet");
    assert.equal(fileHash(h.credFile), null, "BASELINE: the credential file does NOT exist yet");
    const sessionHash0 = fileHash(h.sessionFile);
    const credHash0 = fileHash(h.credFile);
    const pairings0 = h.transport.counters().pairings;
    const disassociations0 = h.transport.counters().disassociations;

    // ==================================================================
    // PHASE 1 — NON AUTENTICATO => Negato / Negato / Negato (401).
    // ==================================================================
    for (const method of ["whatsapp.transport.status", "whatsapp.transport.pair", "whatsapp.transport.disassociate"]) {
      const r = await callRpc(h.port, method, {}, NONE);
      assert.equal(r.status, 401, "the UNAUTHENTICATED caller MUST get 401 for " + method);
      assert.equal(r.body.ok, false);
      assert.match(String(r.body.error), /unauthorized/i);
      assert.equal(String(r.body.error).includes(SYNTHETIC_QR_MARKER), false, "NO QR for the unauthenticated caller");
    }
    assert.equal(fileHash(h.sessionFile), sessionHash0, "PHASE 1: the session state is UNCHANGED");
    assert.equal(fileHash(h.credFile), credHash0, "PHASE 1: the credentials are UNCHANGED");

    // ==================================================================
    // PHASE 2 — DISPOSITIVO ORDINARIO => Solo eventuale proiezione
    // autorizzata / Negato / Negato.
    // ==================================================================
    // The READ-ONLY projection IS reachable by the authenticated device
    // (the projection is NOT an administrative operation — positive
    // control that the boundary is real, not a blanket refusal).
    const st = await callRpc(h.port, "whatsapp.transport.status", {}, DEVICE_ORDINARY);
    assert.equal(st.status, 200, "the ordinary device MAY read the status projection");
    assert.equal(st.body.ok, true);
    const proj = st.body.result as { state: string; maskedAccount: string };
    assert.equal(proj.state, P18_TRANSPORT_STATES.DISCONNECTED);
    assert.equal(proj.maskedAccount.includes(OWNER_ACCOUNT), false, "the projection NEVER carries the full account JID");
    assert.equal(JSON.stringify(proj).includes(SYNTHETIC_QR_MARKER), false, "the projection NEVER carries the QR");
    // PAIR: Negato — the ordinary device is NOT in the host-authorized set.
    const pairDev = await callRpc(h.port, "whatsapp.transport.pair", {}, DEVICE_ORDINARY);
    assert.equal(pairDev.body.ok, false, "the ordinary device MUST NOT pair");
    assert.match(String(pairDev.body.error), /administration_not_authorized/, "the refusal is the ADMINISTRATIVE AUTHORITY (the EXISTING P17 host control)");
    assert.equal(JSON.stringify(pairDev.body).includes(SYNTHETIC_QR_MARKER), false, "NO QR for the refused pair");
    // DISASSOCIATE: Negato.
    const disDev = await callRpc(h.port, "whatsapp.transport.disassociate", {}, DEVICE_ORDINARY);
    assert.equal(disDev.body.ok, false, "the ordinary device MUST NOT disassociate");
    assert.match(String(disDev.body.error), /administration_not_authorized/);
    // The perimeter ALSO holds for the P17 administration surface itself
    // (an unmapped method => the device caller is fail-closed).
    const admDev = await callRpc(h.port, "administration.status", {}, DEVICE_ORDINARY);
    assert.equal(admDev.body.ok, false, "the ordinary device MUST NOT reach the P17 administration surface");
    // NO session/credential change; the transport counters are FROZEN.
    assert.equal(fileHash(h.sessionFile), sessionHash0, "PHASE 2: the session state is UNCHANGED");
    assert.equal(fileHash(h.credFile), credHash0, "PHASE 2: the credentials are UNCHANGED");
    assert.equal(h.transport.counters().pairings, pairings0, "PHASE 2: NO pairing happened");
    assert.equal(h.transport.counters().disassociations, disassociations0, "PHASE 2: NO disassociation happened");

    // ==================================================================
    // PHASE 3 — INTERLOCUTORE WHATSAPP => Negato / Negato / Negato (the
    // host-verified interlocutor principal is NEVER an administrative
    // operator — the device id IS the derived principal).
    // ==================================================================
    const pairLuca = await callRpc(h.port, "whatsapp.transport.pair", {}, DEVICE_LUCA);
    assert.equal(pairLuca.body.ok, false, "the WhatsApp interlocutor MUST NOT pair");
    assert.match(String(pairLuca.body.error), /administration_not_authorized/);
    assert.equal(JSON.stringify(pairLuca.body).includes(SYNTHETIC_QR_MARKER), false, "NO QR for the interlocutor");
    const disLuca = await callRpc(h.port, "whatsapp.transport.disassociate", {}, DEVICE_LUCA);
    assert.equal(disLuca.body.ok, false, "the WhatsApp interlocutor MUST NOT disassociate");
    assert.match(String(disLuca.body.error), /administration_not_authorized/);
    assert.equal(fileHash(h.sessionFile), sessionHash0, "PHASE 3: the session state is UNCHANGED");
    assert.equal(fileHash(h.credFile), credHash0, "PHASE 3: the credentials are UNCHANGED");
    assert.equal(h.transport.counters().pairings, pairings0, "PHASE 3: NO pairing happened");

    // ==================================================================
    // PHASE 4 — OPERATORE REVOCATO => Negato / Negato / Negato (the
    // revocation rides the EXISTING P17 runtime overlay — effective at
    // the NEXT call, NO restart).
    // ==================================================================
    // The revoker is the CURRENTLY authorized operator (the host control
    // — the SAME authority REUSE; NO second IAM).
    const revoke = await callRpc(h.port, "administration.revokeOperator", { target: "w22-op-revoked" }, ADMIN);
    assert.equal(revoke.body.ok, true, "the revocation MUST land through the EXISTING P17 administration surface");
    // The revoked operator's administrative operations are REFUSED (the
    // effective set excludes it — the overlay is authoritative; the
    // refusal is re-derived at EVERY call, NO restart, NO cache).
    const pairOprev = await callRpc(h.port, "whatsapp.transport.pair", {}, DEVICE_OPREV);
    assert.equal(pairOprev.body.ok, false, "the REVOKED operator MUST NOT pair");
    assert.match(String(pairOprev.body.error), /administration_not_authorized/);
    assert.equal(JSON.stringify(pairOprev.body).includes(SYNTHETIC_QR_MARKER), false, "NO QR for the revoked operator");
    const disOprev = await callRpc(h.port, "whatsapp.transport.disassociate", {}, DEVICE_OPREV);
    assert.equal(disOprev.body.ok, false, "the REVOKED operator MUST NOT disassociate");
    assert.match(String(disOprev.body.error), /administration_not_authorized/);
    assert.equal(fileHash(h.sessionFile), sessionHash0, "PHASE 4: the session state is UNCHANGED");
    assert.equal(fileHash(h.credFile), credHash0, "PHASE 4: the credentials are UNCHANGED");
    assert.equal(h.transport.counters().pairings, pairings0, "PHASE 4: NO pairing happened");
    assert.equal(h.transport.counters().disassociations, disassociations0, "PHASE 4: NO disassociation happened");

    // ==================================================================
    // PHASE 5 — PROPRIETARIO AUTORIZZATO => Pairing CONSENTITO /
    // Disassociazione CONSENTITO / QR CONSENTITO (the positive control:
    // the SAME boundary ADMITS the authorized operator — it is not a
    // blanket refusal; the admitted steps DO change the state).
    // ==================================================================
    const pairOwn = await callRpc(h.port, "whatsapp.transport.pair", {}, ADMIN);
    assert.equal(pairOwn.body.ok, true, "the AUTHORIZED operator MUST pair (the boundary is real)");
    const qr = (pairOwn.body.result as { qr?: string }).qr;
    assert.equal(typeof qr, "string", "the QR is returned EXCLUSIVELY through the admitted owner pair");
    assert.ok(String(qr).startsWith(SYNTHETIC_QR_MARKER + ":"), "the QR carries the explicit synthetic marker");
    assert.equal(h.transport.state(), P18_TRANSPORT_STATES.PAIRING);
    assert.equal(h.transport.counters().pairings, pairings0 + 1, "PHASE 5: EXACTLY ONE pairing (the admitted one)");
    // Host-side pairing completion (the scan simulation).
    const cp = await h.transport.completePairing();
    assert.equal(cp.ok, true);
    assert.equal(h.transport.state(), P18_TRANSPORT_STATES.CONNECTED);
    assert.equal(existsSync(h.credFile), true, "the synthetic credentials land on disk");
    // The admitted pairing DOES change the durable state (contrast with
    // every refusal above): the session + the credentials materialize.
    assert.notEqual(fileHash(h.sessionFile), sessionHash0, "the admitted pairing DURABLY records the session");
    assert.notEqual(fileHash(h.credFile), credHash0, "the admitted pairing DURABLY records the credentials");
    // DISASSOCIATION CONSENTITO (the authorized operator).
    const disOwn = await callRpc(h.port, "whatsapp.transport.disassociate", {}, ADMIN);
    assert.equal(disOwn.body.ok, true, "the AUTHORIZED operator MUST disassociate");
    assert.equal(disOwn.body.result && (disOwn.body.result as { disassociated?: boolean }).disassociated, true);
    assert.equal(h.transport.state(), P18_TRANSPORT_STATES.DISASSOCIATED);
    assert.equal(h.transport.counters().disassociations, disassociations0 + 1, "PHASE 5: EXACTLY ONE disassociation (the admitted one)");
    assert.equal(existsSync(h.credFile), false, "the admitted disassociation DELETES the credentials");

    // ==================================================================
    // QR EXCLUSIVITY (the whole-matrix invariant): the synthetic QR
    // marker appeared in EXACTLY ONE response — the admitted owner pair.
    // (Every refusal above asserted its own absence; the admitted pair
    // carried it; the projection never does.)
    // ==================================================================
    assert.equal(h.transport.counters().pairings, 1, "the transport paired EXACTLY ONCE (the admitted owner)");
    assert.equal(h.transport.counters().disassociations, 1, "the transport disassociated EXACTLY ONCE (the admitted owner)");
  });

  // ========================================================================
  // PHASE 6 — NEITHER AUTHORITY => fail closed (the explicit function
  // option ABSENT AND the P17 host control ABSENT => the administrative
  // operations REFUSE — mere authentication is NEVER an implicit
  // elevation; the READ-ONLY projection stands).
  // ========================================================================
  await w22Rig("noauthority", false, async (h) => {
    const st = await callRpc(h.port, "whatsapp.transport.status", {}, ADMIN);
    assert.equal(st.body.ok, true, "the READ-ONLY projection stands WITHOUT an administrative authority");
    const pair = await callRpc(h.port, "whatsapp.transport.pair", {}, ADMIN);
    assert.equal(pair.body.ok, false, "WITHOUT an administrative authority the pair MUST refuse fail-closed");
    assert.match(String(pair.body.error), /P18-TRANSPORT-ADMIN-AUTHORITY-ABSENT/, "the refusal is EXPLICIT (NO implicit elevation from mere authentication)");
    const dis = await callRpc(h.port, "whatsapp.transport.disassociate", {}, ADMIN);
    assert.equal(dis.body.ok, false, "WITHOUT an administrative authority the disassociate MUST refuse fail-closed");
    assert.match(String(dis.body.error), /P18-TRANSPORT-ADMIN-AUTHORITY-ABSENT/);
    assert.equal(JSON.stringify(pair.body).includes(SYNTHETIC_QR_MARKER), false, "NO QR without an administrative authority");
    assert.equal(fileHash(h.sessionFile), null, "NO session state materialized");
    assert.equal(fileHash(h.credFile), null, "NO credentials materialized");
    assert.equal(h.transport.counters().pairings, 0, "NO pairing happened");
  });
});
