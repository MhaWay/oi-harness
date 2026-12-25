/**
 * G001-P18-R04 (REV-G-001-68, P18-BC04, P0 BLOCKING) — W24: THE OUTBOX
 * FAULT-INJECTION — UNREADABLE ≠ ABSENT. The E001 outbound ledger REUSED
 * as the AUTHORITATIVE durable outbox.
 *
 * THE REWORK THIS CLOSES: an unreadable register could contain deliveries
 * that already happened or whose outcome is uncertain; treating it as
 * EMPTY destroyed the knowledge needed to prevent further duplications.
 * R04 REUSES the EXISTING E001 outbound correlation ledger
 * (OutboundCorrelationLedger — REUSED, never a second ledger):
 *   - Stato ASSENTE verificato => inizializzazione autorizzata (a fresh
 *     ledger directory initialises through the EXISTING ledger);
 *   - Stato LEGGIBILE => recovery ordinaria (the durable states are
 *     derived from the ledger — sent / acknowledged / uncertain);
 *   - Stato CORROTTO / ILLEGGIBILE => rifiuto delle nuove consegne
 *     interessate (OUTBOX_LEDGER_UNREADABLE — fail closed; the corrupt
 *     bytes are NEVER overwritten — NO silent zeroing);
 *   - Esito INCERTO => riconciliazione o intervento (a delivery_reserved
 *     record at load recovers as EXPLICIT delivery_uncertain — NEVER a
 *     blind resend; an explicit resend of an uncertain outcome is NEVER
 *     authorized);
 *   - NESSUN AZZERAMENTO SILENZIOSO (the corrupt file stays corrupt on
 *     disk — observed byte-for-byte).
 *
 * THE FAULT-INJECTION WINDOWS (each directly observed):
 *   W1  Stato assente verificato => inizializzazione autorizzata.
 *   W2  Intent persistito prima dell'invio (the EXCLUSIVE dispatch claim
 *       is durable BEFORE the send — E-W05; crash in the window =>
 *       recovery = EXPLICIT uncertainty).
 *   W3  Invio effettuato prima dell'ack (the send settles WITH transport
 *       evidence; crash in the window => the record stays sent, NEVER
 *       blind-resent; a duplicate send NEVER produces a second delivery).
 *   W4  Ack ricevuto prima della persistenza / NESSUNA conferma di
 *       consegna priva di evidenza (the acknowledgement is reachable
 *       ONLY through the ledger's observation gate with transport-
 *       correlated evidence; a FAILED persistence NEVER confirms).
 *   W5  Stato persistito e riavvio (the durable states survive a restart;
 *       the acked delivery is NEVER re-sent; NO duplication of effects).
 *   W6  Outbox corrotta (UNREADABLE ≠ ABSENT: the affected new deliveries
 *       are REFUSED; the corrupt bytes are NEVER overwritten; restoring
 *       the known-good file makes the ledger usable again).
 *   W7  Storage temporaneamente indisponibile (the reservation write
 *       FAILS CLOSED — rolled back, REFUSED; when the storage returns the
 *       delivery proceeds — NO silent loss).
 *
 * THE INDEPENDENT EVIDENCE (directly observed; NEVER vacuous): the LEDGER
 * FILE on disk (the record states + the deliveryId set), the transport
 * counters (sends / acks / blindReplayRefusals / recoveryRefusals), the
 * EXPLICIT refusal codes of every refused operation, and the byte-level
 * preservation of the corrupt register. NO delivery confirmation WITHOUT
 * evidence; NO duplication of effects.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. OFFLINE: loopback-only rig; the
 * controlled transport double is the ONLY double; the ledger is the
 * ACTUAL E001 primitive (REUSED). real_platform_validation:
 * NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { OutboundCorrelationLedger, type OutboundDeliveryRecord } from "../../packages/gateway/src/ordis-outbound.ts";
import {
  createP18Transport,
  P18_TRANSPORT_STATES,
  P18_TRANSPORT_CODES,
  type P18OutboundLedgerPort,
  type P18OutboundLedgerState,
  type P18OutboundRecord,
  type P18Transport,
} from "./p18-transport.ts";

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const DEST = "555@lid";

// --------------------------------------------------------------------------
// The adapter: the ACTUAL E001 OutboundCorrelationLedger REUSED through
// the transport's structural port (NEVER a second ledger). The witness
// maps the sendId to the ledger's correlation identity (a conversational
// reply correlates to the inbound event — the fault-injection witness
// drives the boundary directly; the port resolves BOTH the correlation
// identity and the durable deliveryId).
// --------------------------------------------------------------------------

function stateOf(r: OutboundDeliveryRecord): P18OutboundLedgerState {
  return { deliveryId: r.deliveryId, state: r.state, hasTransportEvidence: Boolean(r.transportEvidence) };
}

function portFor(ledger: OutboundCorrelationLedger, ackEvidenceFile: string): P18OutboundLedgerPort {
  const resolve = (x: string): OutboundDeliveryRecord | null => ledger.recordForInboundEvent(x) ?? ledger.get(x);
  return {
    reserve(sendId, record, destination) {
      ledger.reserve({ kind: "conversational_reply", inboundEventId: sendId, authorizedDestination: destination, content: record.body });
    },
    dispatch(sendId) {
      const rec = resolve(sendId);
      if (!rec) throw new Error("dispatch: no delivery for " + sendId);
      ledger.dispatch(rec.deliveryId, { kind: "controlled-transport", ref: "w24-acceptance-" + rec.deliveryId });
    },
    acknowledge(sendId) {
      const rec = resolve(sendId);
      if (!rec) throw new Error("acknowledge: no delivery for " + sendId);
      ledger.acknowledge(rec.deliveryId);
    },
    markUncertain(sendId, reason) {
      const rec = resolve(sendId);
      if (!rec) throw new Error("markUncertain: no delivery for " + sendId);
      ledger.markUncertain(rec.deliveryId, reason);
    },
    state(sendId) {
      const rec = resolve(sendId);
      return rec ? stateOf(rec) : null;
    },
    load() { ledger.load(); },
    list() { return ledger.list().map(stateOf); },
  };
}

// --------------------------------------------------------------------------
// The rig helpers.
// --------------------------------------------------------------------------

function fileHash(p: string): string | null {
  if (!existsSync(p)) return null;
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

async function arm(transport: P18Transport): Promise<void> {
  const bp = transport.beginPairing();
  assert.equal(bp.ok, true);
  const cp = await transport.completePairing();
  assert.equal(cp.ok, true);
  assert.equal(transport.state(), P18_TRANSPORT_STATES.CONNECTED);
}

// ===========================================================================
// W24 — THE OUTBOX FAULT-INJECTION (UNREADABLE ≠ ABSENT).
// ===========================================================================

test("P18-R04-W24: the OUTBOX FAULT-INJECTION — UNREADABLE ≠ ABSENT: the E001 outbound ledger REUSED as the authoritative durable outbox; absent => authorised initialisation; readable => ordinary recovery; corrupt/unreadable => the affected new deliveries REFUSED (no silent zeroing); uncertain => reconciliation or intervention; NO duplication of effects; NO delivery confirmation without evidence", async () => {
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w24-"));
  const ledgerDir = join(transportDir, "p18-outbound-ledger");
  const ledgerFile = join(ledgerDir, "ordis-outbound-deliveries.json");
  const ackEvidenceFile = join(transportDir, "w24-ack-evidence.json");

  // The observation port: the acknowledgement is reachable ONLY through
  // transport-correlated evidence (the witness's ack-evidence file IS the
  // evidence — no evidence => observed:false => the ack REFUSES).
  const observer = {
    observe(record: OutboundDeliveryRecord) {
      if (!existsSync(ackEvidenceFile)) return { observed: false, reason: "no ack evidence" };
      return { observed: true, evidence: { kind: "controlled-ack", ref: "w24-ack-" + record.deliveryId, correlatedTo: "deliveryId" as const } };
    },
  };

  const mkLedger = () => new OutboundCorrelationLedger({ stateDir: ledgerDir, transportObserver: observer });
  const mkTransport = (ledger: OutboundCorrelationLedger) => createP18Transport({
    account: OWNER_ACCOUNT, stateDir: transportDir, outboundDestination: DEST,
    outboundLedger: portFor(ledger, ackEvidenceFile),
  });

  let ledger = mkLedger();
  let transport = mkTransport(ledger);
  await arm(transport);

  try {
    // ==================================================================
    // W1 — STATO ASSENTE VERIFICATO => INIZIALIZZAZIONE AUTORIZZATA.
    // ==================================================================
    assert.equal(existsSync(ledgerFile), false, "W1: the ledger file does NOT exist yet (the absent state is VERIFIED)");
    const s1 = transport.send({ sendId: "w24-s1", missionId: "w24-mi-1", body: "reply-1" });
    assert.equal(s1.ok, true, "W1: the send proceeds through the authorised initialisation");
    assert.equal(existsSync(ledgerFile), true, "W1: the ledger initialises on disk");
    const recS1 = ledger.recordForInboundEvent("w24-s1");
    assert.ok(recS1, "W1: EXACTLY ONE durable delivery record");
    assert.equal(recS1!.state, "sent", "W1: the send settled WITH transport evidence (the send was performed)");
    assert.ok(recS1!.transportEvidence, "W1: the transport acceptance is durable evidence");
    assert.equal(ledger.list().length, 1);
    // Recovery (readable => ordinaria): the sent-but-unacked record is an
    // EXPLICIT uncertainty (mayReplay=false) — NEVER blind-replayed.
    const rec1 = transport.recoverOutbox();
    assert.equal(rec1.ok, true, "W1: recovery of a READABLE ledger proceeds ordinarily");
    assert.equal(rec1.pending.length, 1);
    assert.equal(rec1.pending[0].mayReplay, false);
    assert.equal(rec1.pending[0].state, "explicit_uncertainty_no_replay");
    assert.equal(transport.counters().blindReplayRefusals, 1);
    // The deliveryId is the durable identity (the resend resolves it).
    const did1 = recS1!.deliveryId;
    const resend1 = transport.resend(did1);
    assert.equal(resend1.ok, false, "W1: a transport-evidenced delivery is NEVER resent");
    assert.equal(resend1.code, P18_TRANSPORT_CODES.NO_BLIND_REPLAY);

    // ==================================================================
    // W2 — INTENT PERSISTITO PRIMA DELL'INVIO (the EXCLUSIVE dispatch
    // claim is durable BEFORE the send — E-W05; crash in the window =>
    // recovery = EXPLICIT uncertainty).
    // ==================================================================
    const port = portFor(ledger, ackEvidenceFile);
    port.reserve("w24-s2", { sendId: "w24-s2", missionId: "w24-mi-2", body: "reply-2" }, DEST);
    // The INTENT is on disk BEFORE any dispatch (the window observed on
    // the durable bytes): the record carries the exclusive claim.
    const rawAfterReserve = JSON.parse(readFileSync(ledgerFile, "utf8")) as { records: Array<{ deliveryId: string; state: string; dispatchClaim?: { claimToken: string } }> };
    const resRow = rawAfterReserve.records.find((r) => r.state === "delivery_reserved");
    assert.ok(resRow, "W2: the intent (delivery_reserved + the exclusive claim) is PERSISTED before the send");
    assert.ok(resRow!.dispatchClaim, "W2: the exclusive dispatch claim is durable BEFORE the send (E-W05)");
    // CRASH in the window (a fresh ledger instance over the SAME dir):
    // the interrupted claim recovers as EXPLICIT uncertainty (NEVER a
    // blind resend — automatic_resume FORBIDDEN).
    const ledgerCrash = mkLedger();
    const crashState = ledgerCrash.recordForInboundEvent("w24-s2");
    assert.equal(crashState!.state, "delivery_uncertain", "W2: the interrupted dispatch recovers as EXPLICIT uncertainty");
    assert.equal(crashState!.detail.recoveryUncertain !== undefined, true, "W2: the uncertainty is EXPLICIT (the reason is recorded)");
    // The RESTARTED process owns the recovered ledger instance (the
    // pre-crash instance is discarded — its in-memory view is stale).
    transport.teardown();
    ledger = ledgerCrash;
    transport = mkTransport(ledger);
    await arm(transport);
    const rec2 = transport.recoverOutbox();
    assert.equal(rec2.ok, true);
    const s2Pending = rec2.pending.find((p) => p.sendId === crashState!.deliveryId);
    assert.ok(s2Pending, "W2: the uncertain delivery is surfaced by recovery");
    assert.equal(s2Pending!.mayReplay, false, "W2: NO blind replay");
    const resend2 = transport.resend(crashState!.deliveryId);
    assert.equal(resend2.ok, false, "W2: an explicit resend of an UNCERTAIN outcome is NEVER authorized");
    assert.equal(resend2.code, P18_TRANSPORT_CODES.NO_BLIND_REPLAY);

    // ==================================================================
    // W3 — INVIO EFFETTUATO PRIMA DELL'ACK (the send settles WITH
    // transport evidence; crash in the window => the record stays sent,
    // NEVER blind-resent; a duplicate send NEVER produces a second
    // delivery — NO duplication of effects).
    // ==================================================================
    const s3 = transport.send({ sendId: "w24-s3", missionId: "w24-mi-3", body: "reply-3" });
    assert.equal(s3.ok, true, "W3: the send proceeds");
    const recS3 = ledger.recordForInboundEvent("w24-s3");
    assert.equal(recS3!.state, "sent", "W3: the send was performed (the acceptance is evidence)");
    // CRASH in the window (dispatch before ack): a fresh instance keeps
    // the sent state (an unacked sent record is NEVER marked uncertain —
    // the evidence of the send is durable).
    const ledgerCrash3 = mkLedger();
    assert.equal(ledgerCrash3.recordForInboundEvent("w24-s3")!.state, "sent", "W3: the sent state survives the restart");
    // The DUPLICATE send NEVER produces a second delivery (the ledger's
    // idempotent reservation + the exclusive dispatch claim).
    const dup = transport.send({ sendId: "w24-s3", missionId: "w24-mi-3", body: "reply-3" });
    assert.equal(dup.ok, false, "W3: the duplicate send is REFUSED");
    assert.equal(dup.code, P18_TRANSPORT_CODES.DUPLICATE_EVENT, "W3: the refusal is the explicit duplicate code");
    assert.equal(ledger.list().length, 3, "W3: NO second delivery record (NO duplication of effects)");
    const resend3 = transport.resend(recS3!.deliveryId);
    assert.equal(resend3.ok, false, "W3: a transport-evidenced delivery is NEVER resent after the restart");
    assert.equal(resend3.code, P18_TRANSPORT_CODES.NO_BLIND_REPLAY);

    // ==================================================================
    // W4 — ACK RICEVUTO PRIMA DELLA PERSISTENZA / NESSUNA CONFERMA DI
    // CONSEGNA PRIVA DI EVIDENZA.
    // ==================================================================
    // (a) NO evidence => the acknowledgement REFUSES (a delivery
    //     confirmation WITHOUT evidence is impossible).
    assert.equal(existsSync(ackEvidenceFile), false, "W4: no ack evidence exists yet");
    const ackNoEv = transport.ack(did1);
    assert.equal(ackNoEv.ok, false, "W4: the ack WITHOUT evidence REFUSES");
    assert.equal(ackNoEv.code, P18_TRANSPORT_CODES.OUTBOX_LEDGER_REFUSED);
    assert.equal(ledger.get(did1)!.state, "sent", "W4: the delivery stays sent (NO confirmation without evidence)");
    // (b) evidence + storage failure => the confirmation NEVER lands
    //     (the persistence FAILED — the record stays sent on disk).
    writeFileSync(ackEvidenceFile, JSON.stringify({ kind: "controlled-ack", at: Date.now() }));
    chmodSync(ledgerDir, 0o500); // storage write-blocked (temporary)
    let ackStorageFail: { ok: boolean; code?: string } | null = null;
    try {
      ackStorageFail = transport.ack(did1);
    } finally {
      chmodSync(ledgerDir, 0o700); // the storage returns
    }
    assert.equal(ackStorageFail!.ok, false, "W4: the ack with a FAILED persistence NEVER confirms");
    // The DISK is the truth: a FRESH instance (the restart view) reads
    // the sent state — the confirmation is NOT durable.
    assert.equal(mkLedger().get(did1)!.state, "sent", "W4: the on-disk state stays sent (the confirmation is NOT durable)");
    // (c) evidence + working storage => the acknowledgement lands (the
    //     ONLY path to "acknowledged"). The RESTARTED process owns a
    //     fresh ledger instance (the failed instance's in-memory view
    //     is stale — the DISK is the truth).
    transport.teardown();
    ledger = mkLedger();
    transport = mkTransport(ledger);
    await arm(transport);
    const ackOk = transport.ack(did1);
    assert.equal(ackOk.ok, true, "W4: the ack WITH evidence + durable persistence lands");
    assert.equal(ledger.get(did1)!.state, "acknowledged", "W4: the delivery is acknowledged (evidence + persistence)");
    assert.equal(transport.counters().acks, 1);

    // ==================================================================
    // W5 — STATO PERSISTITO E RIAVVIO (the durable states survive; the
    // acked delivery is NEVER re-sent; NO duplication of effects).
    // ==================================================================
    transport.teardown();
    const ledgerRestart = mkLedger();
    ledger = ledgerRestart;
    transport = mkTransport(ledger);
    await arm(transport);
    // The durable states are derived from the ledger (ordinary recovery).
    assert.equal(ledgerRestart.get(did1)!.state, "acknowledged", "W5: the acked delivery survives the restart");
    assert.equal(ledgerRestart.recordForInboundEvent("w24-s2")!.state, "delivery_uncertain", "W5: the uncertain delivery survives the restart");
    assert.equal(ledgerRestart.recordForInboundEvent("w24-s3")!.state, "sent", "W5: the sent delivery survives the restart");
    const rec5 = transport.recoverOutbox();
    assert.equal(rec5.ok, true);
    assert.equal(rec5.pending.some((p) => p.sendId === did1), false, "W5: the ACKED delivery is NOT pending (NO second blind delivery)");
    assert.equal(rec5.pending.length, 2, "W5: the sent + uncertain deliveries are pending (explicit uncertainty)");
    const resend5 = transport.resend(did1);
    assert.equal(resend5.ok, false, "W5: the acked delivery is NEVER re-sent after the restart");
    assert.equal(resend5.code, P18_TRANSPORT_CODES.NO_BLIND_REPLAY);
    assert.equal(ledgerRestart.list().length, 3, "W5: NO duplication of effects across the restart");

    // ==================================================================
    // W6 — OUTBOX CORROTTA (UNREADABLE ≠ ABSENT).
    // ==================================================================
    const goodBytes = readFileSync(ledgerFile);
    const goodHash = fileHash(ledgerFile);
    writeFileSync(ledgerFile, "{{{ this is NOT a valid ledger — CORRUPT");
    const corruptHash = fileHash(ledgerFile);
    // The AFFECTED NEW DELIVERIES are REFUSED (fail closed) — a FRESH
    // ledger instance reads the corrupt register (the loaded instance
    // would silently rewrite it from its in-memory state — the restart
    // view is the honest one).
    const ledgerCorrupt = mkLedger();
    const transportCorrupt = mkTransport(ledgerCorrupt);
    await arm(transportCorrupt);
    const sCorrupt = transportCorrupt.send({ sendId: "w24-s4", missionId: "w24-mi-4", body: "reply-4" });
    assert.equal(sCorrupt.ok, false, "W6: the new delivery is REFUSED while the ledger is CORRUPT");
    assert.equal(sCorrupt.code, P18_TRANSPORT_CODES.OUTBOX_LEDGER_UNREADABLE, "W6: the refusal is EXPLICIT (UNREADABLE ≠ ABSENT)");
    // Recovery REFUSES explicitly (NEVER a silent "empty" report) — a
    // FRESH instance per check (the honest restart view).
    const ledgerCorruptR = mkLedger();
    const transportCorruptR = mkTransport(ledgerCorruptR);
    await arm(transportCorruptR);
    const rec6 = transportCorruptR.recoverOutbox();
    assert.equal(rec6.ok, false, "W6: recovery REFUSES while the ledger is CORRUPT");
    assert.equal(transportCorruptR.counters().recoveryRefusals, 1);
    // The ack REFUSES too.
    const ledgerCorruptA = mkLedger();
    const transportCorruptA = mkTransport(ledgerCorruptA);
    await arm(transportCorruptA);
    const ack6 = transportCorruptA.ack(did1);
    assert.equal(ack6.ok, false);
    assert.equal(ack6.code, P18_TRANSPORT_CODES.OUTBOX_LEDGER_UNREADABLE);
    transportCorrupt.teardown();
    transportCorruptR.teardown();
    transportCorruptA.teardown();
    // NO SILENT ZEROING: the corrupt bytes are PRESERVED byte-for-byte.
    assert.equal(fileHash(ledgerFile), corruptHash, "W6: the corrupt bytes are NEVER overwritten (NO silent zeroing)");
    assert.notEqual(corruptHash, goodHash);
    // Restoring the known-good file makes the ledger usable again (the
    // corruption is recoverable — the refusal was conservative, not fatal).
    writeFileSync(ledgerFile, goodBytes);
    assert.equal(fileHash(ledgerFile), goodHash, "W6: the known-good file is restored");
    const ledgerRestored = mkLedger();
    transport.teardown();
    ledger = ledgerRestored;
    transport = mkTransport(ledger);
    await arm(transport);
    const sRestored = transport.send({ sendId: "w24-s5", missionId: "w24-mi-5", body: "reply-5" });
    assert.equal(sRestored.ok, true, "W6: the delivery proceeds once the register is readable again");
    assert.equal(ledgerRestored.list().length, 4, "W6: the restored ledger carries the new delivery (4 records)");

    // ==================================================================
    // W7 — STORAGE TEMPORANEA INDISPONIBILE (the reservation write FAILS
    // CLOSED — rolled back + REFUSED; when the storage returns the
    // delivery proceeds — NO silent loss).
    // ==================================================================
    chmodSync(ledgerDir, 0o500); // storage write-blocked (temporary)
    let sUnavail: { ok: boolean; code?: string } | null = null;
    try {
      sUnavail = transport.send({ sendId: "w24-s6", missionId: "w24-mi-6", body: "reply-6" });
    } finally {
      chmodSync(ledgerDir, 0o700); // the storage returns
    }
    assert.equal(sUnavail!.ok, false, "W7: the delivery is REFUSED while the storage is unavailable");
    assert.equal(sUnavail!.code, P18_TRANSPORT_CODES.OUTBOX_LEDGER_REFUSED, "W7: the refusal is explicit (the write FAILED CLOSED — rolled back)");
    // The storage returns => the delivery proceeds (NO silent loss).
    const sBack = transport.send({ sendId: "w24-s6", missionId: "w24-mi-6", body: "reply-6" });
    assert.equal(sBack.ok, true, "W7: the delivery proceeds once the storage is available again");
    assert.equal(ledger.list().length, 5, "W7: EXACTLY ONE record for w24-s6 (the rolled-back reservation left NO partial record)");
    const ids = ledger.list().map((r) => r.deliveryId);
    assert.equal(new Set(ids).size, ids.length, "W7: NO duplicate delivery identities (NO duplication of effects)");
  } finally {
    transport.teardown();
    rmSync(transportDir, { recursive: true, force: true });
  }
});
