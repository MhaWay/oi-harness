/**
 * G001-P16-C (HC-01) — HOST LIFECYCLE WITNESSES (gate G1). The
 * controlled-transport scope: EVERY witness runs against a CONTROLLED
 * TRANSPORT DOUBLE (synthetic socket events; no network). connect() is
 * NEVER executed (the Baileys client library is never imported and
 * never installed). The PR#5 bridge (bridge.mjs) is PRESERVED
 * byte-identically — these witnesses exercise the HOST obligations
 * around it (host-lifecycle.ts).
 *
 * WITNESS MATRIX (P16C-L0..L5):
 *  L0 the account is PINNED BEFORE pairing + the protected per-account
 *     key store: invalid account JID refused; dir 0o700; key file
 *     0o600; save/load round-trip; corrupt key file REFUSES (never
 *     silently absent); logout deletes the key material.
 *  L1 saveCreds is SERIALIZED (one concurrent write at a time; order
 *     preserved) — the bridge's creds.update path rides the serialized
 *     host writer.
 *  L2 the logger is SILENT w.r.t. credentials + QR payloads and the QR
 *     renderer is synchronous, LOCAL-only, cleared on null, never
 *     persisted/logged (the attach() QR lifecycle over the controlled
 *     transport double).
 *  L3 onError carries EXPLICIT stop codes (the bridge emits
 *     whatsapp_bridge_stopped; silent failure forbidden): a mismatched
 *     linked account at open triggers the explicit code; detach()
 *     removes listeners ONLY (NOT a teardown — the socket is NOT
 *     ended by detach).
 *  L4 bounded reconnect + logout + key deletion + socket teardown
 *     policy (host-side): the reconnect budget is bounded; exhaustion
 *     is an EXPLICIT terminal code; logout deletes the keys AND ends
 *     the socket (teardown); a logged-out host never reconnects.
 *  L5 SEAM-LESS CONTROL: with the host lifecycle components UNUSED the
 *     bridge semantics are unchanged (the PR#5 draft behavior holds —
 *     the additive host layer is inert by construction).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, existsSync, readdirSync, statSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attach, createBridge } from "./bridge.mjs";
import {
  HostKeyStore,
  HostLifecycleError,
  HostStopPolicy,
  HOST_STOP_CODES,
  createLocalQrRenderer,
  createSerializedCredsWriter,
  createSilentHostLogger,
  pinExpectedAccount,
} from "./host-lifecycle.ts";

const ACCOUNT = "1@s.whatsapp.net";
const ALICE = "2@lid";
const ROOM = "4@g.us";
const grant = (sender, chat, action = "chat", target = chat) => ({ account: ACCOUNT, sender, chat, action, target });
function event(chat, participant, text = "/oi hello", fromMe = false, id = "m1") {
  return { type: "notify", messages: [{ key: { remoteJid: chat, participant, fromMe, id }, pushName: "Owner", message: { conversation: text } }] };
}

// ===========================================================================
// L0 — PIN + PROTECTED KEY STORE
// ===========================================================================

test("P16C-L0: the expected linked account is pinned BEFORE pairing; the key store is protected (0o700 dir / 0o600 file); corrupt keys REFUSE; logout deletes", () => {
  // The pin refuses an invalid account JID BEFORE pairing (the same
  // refusal the bridge's createBridge makes).
  assert.equal(pinExpectedAccount(ACCOUNT), ACCOUNT);
  assert.throws(() => pinExpectedAccount("not-a-jid"), HostLifecycleError);
  assert.throws(() => pinExpectedAccount(ROOM), HostLifecycleError);
  // The bridge itself also refuses an invalid account (preserved).
  assert.throws(() => createBridge({ account: "bad", grants: () => [], turn: () => "", send: () => {}, active: () => true }), /Invalid linked account/);

  const dir = mkdtempSync(join(tmpdir(), "oi-p16c-l0-"));
  try {
    const store = new HostKeyStore({ dir: join(dir, "keys"), account: ACCOUNT });
    assert.equal(store.load(), null, "an absent key file is absent (null)");
    const secret = { node: { noiseKey: "SYNTHETIC-SECRET-NODE-KEY" }, creds: { sound: "SYNTHETIC" } };
    store.save(secret);
    assert.ok(existsSync(store.file), "the key file exists after save");
    assert.equal(statSync(join(dir, "keys")).mode & 0o777, 0o700, "the key directory is protected 0o700");
    assert.equal(statSync(store.file).mode & 0o777, 0o600, "the key file is protected 0o600");
    assert.deepEqual(store.load(), secret, "the save/load round-trip is byte-faithful");
    // CORRUPT key file => THROW (fail closed; never silently absent).
    writeFileSync(store.file, "{corrupt");
    assert.throws(() => store.load(), HostLifecycleError);
    // Logout deletes the key material.
    store.delete();
    assert.equal(existsSync(store.file), false, "logout DELETES the key material");
    // The directory listing never contains a tmp leftover.
    assert.equal(readdirSync(join(dir, "keys")).filter((f) => f.includes(".tmp-")).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// L1 — SERIALIZED saveCreds
// ===========================================================================

test("P16C-L1: saveCreds is serialized (one concurrent write at a time; order preserved) — the bridge creds.update path rides the serialized host writer", async () => {
  const order = [];
  let inFlight = 0;
  let maxSeen = 0;
  const writer = createSerializedCredsWriter(async (state) => {
    inFlight++;
    maxSeen = Math.max(maxSeen, inFlight);
    order.push(state);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
  });
  // Fire N concurrent writes: they MUST NOT overlap.
  await Promise.all([writer.write("c1"), writer.write("c2"), writer.write("c3")]);
  assert.deepEqual(order, ["c1", "c2", "c3"], "the write ORDER is preserved");
  assert.equal(maxSeen, 1, "ONE concurrent write at a time");
  assert.equal(writer.maxConcurrent, 1);
  assert.equal(writer.writes, 3);

  // The bridge's creds.update path (over the controlled transport
  // double) rides the serialized host writer.
  const ev = new EventEmitter();
  const socket = { ev, user: { id: ACCOUNT }, sendMessage: async () => {} };
  let saves = 0;
  const serialized = createSerializedCredsWriter(() => { saves++; });
  const detach = attach(socket, {
    account: ACCOUNT,
    grants: () => [grant(ALICE, ALICE)],
    turn: () => "ok",
    send: () => {},
    showQR: () => {},
    saveCreds: () => serialized.write({}),
    onError: () => {},
  });
  ev.emit("creds.update", {});
  ev.emit("creds.update", {});
  await new Promise((r) => setImmediate(r));
  assert.equal(saves, 2, "both creds updates persisted through the serialized writer");
  assert.equal(serialized.maxConcurrent, 1);
  detach();
});

// ===========================================================================
// L2 — SILENT LOGGER + LOCAL-ONLY QR
// ===========================================================================

test("P16C-L2: the logger is SILENT w.r.t. credentials + QR payloads; showQR is synchronous, LOCAL-only, cleared on null, never persisted/logged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16c-l2-"));
  try {
    const logger = createSilentHostLogger();
    const qr = createLocalQrRenderer();
    const store = new HostKeyStore({ dir: join(dir, "keys"), account: ACCOUNT });
    const ev = new EventEmitter();
    const socket = { ev, user: { id: "1:8@s.whatsapp.net" }, sendMessage: async () => {} };
    const QR_PAYLOAD = "SYNTHETIC-QR-PAYLOAD-DO-NOT-LOG";
    const detach = attach(socket, {
      account: ACCOUNT,
      grants: () => [grant(ALICE, ALICE)],
      turn: () => "ok",
      send: () => {},
      showQR: (payload) => qr.showQR(payload),
      saveCreds: () => store.save({ node: { noiseKey: "SYNTHETIC-SECRET-NODE-KEY" } }),
      onError: () => {},
    });
    // Pairing lifecycle over the controlled transport double.
    ev.emit("connection.update", { qr: QR_PAYLOAD });
    assert.equal(qr.current(), QR_PAYLOAD, "showQR is SYNCHRONOUS: the payload is rendered locally");
    assert.equal(qr.renders, 1);
    // A messages.upsert BEFORE open is inert (the bridge's ready gate).
    ev.emit("messages.upsert", event(ALICE));
    ev.emit("creds.update", {});
    ev.emit("connection.update", { connection: "open" });
    assert.equal(qr.current(), null, "the QR is CLEARED on null at open");
    assert.equal(qr.clears, 1);
    detach();
    // SILENCE: connect() is NEVER executed, so the witness drives the
    // host logger EXACTLY as the transport would (sensitive content
    // handed to every level). The logger records ONLY level names —
    // the QR payload, the credential secret NEVER appear.
    logger.trace("qr: " + QR_PAYLOAD);
    logger.debug("qr: " + QR_PAYLOAD);
    logger.info("creds: SYNTHETIC-SECRET-NODE-KEY");
    logger.warn("auth state: SYNTHETIC-SECRET-NODE-KEY");
    logger.error("creds: SYNTHETIC-SECRET-NODE-KEY");
    logger.child().info(QR_PAYLOAD);
    const logDump = JSON.stringify(logger.levels);
    assert.deepEqual(logger.levels, ["trace", "debug", "info", "warn", "error", "info"], "the logger recorded ONLY level names");
    assert.equal(logDump.includes(QR_PAYLOAD), false, "the QR payload is NEVER logged");
    assert.equal(logDump.includes("SYNTHETIC-SECRET-NODE-KEY"), false, "the credential secret is NEVER logged");
    assert.equal(logDump.includes("qr"), false, "even the level tag carries no content");
    // LOCAL-ONLY: nothing was persisted to the host state dir.
    const dumped = [];
    const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else dumped.push(readFileSync(p, "utf-8")); } };
    walk(dir);
    assert.equal(dumped.some((c) => c.includes(QR_PAYLOAD)), false, "the QR payload is NEVER persisted");
    assert.equal(dumped.some((c) => c.includes(QR_PAYLOAD.replace(/-/g, ""))), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// L3 — EXPLICIT STOP CODES + detach() IS NOT A TEARDOWN
// ===========================================================================

test("P16C-L3: onError carries EXPLICIT stop codes (whatsapp_bridge_stopped; silent failure forbidden); detach() removes listeners ONLY — the socket is NOT ended", async () => {
  const errors = [];
  const stoppedCodes = [];
  const policy = new HostStopPolicy({ maxReconnects: 0, onStopped: (code) => stoppedCodes.push(code) });
  const ev = new EventEmitter();
  let ended = 0;
  const socket = { ev, user: { id: "3@lid" }, sendMessage: async () => {}, end: () => { ended++; } };
  const detach = attach(socket, {
    account: ACCOUNT,
    grants: () => [grant(ALICE, ALICE)],
    turn: () => "ok",
    send: () => {},
    showQR: () => {},
    saveCreds: () => {},
    onError: (code) => { errors.push(code); },
  });
  // A mismatched linked account at open => the bridge's fail() => the
  // EXPLICIT stop code (never silent).
  ev.emit("connection.update", { connection: "open" });
  assert.deepEqual(errors, ["whatsapp_bridge_stopped"], "the bridge emitted the EXPLICIT stop code");
  // The host records the code explicitly (never silent).
  assert.equal(policy.handleBridgeStop(errors[0]), "terminal", "budget 0 => the stop is immediately terminal");
  assert.equal(stoppedCodes[0], "whatsapp_bridge_stopped", "the host recorded the explicit stop code");
  assert.ok(stoppedCodes.includes(HOST_STOP_CODES.RECONNECT_BUDGET_EXHAUSTED), "budget 0 => the exhaustion code is EXPLICIT too");
  // detach() removes listeners ONLY — NOT a teardown: the socket is
  // NOT ended by detach; the host teardown is separate.
  assert.equal(typeof detach, "function");
  detach();
  assert.equal(ev.listenerCount("messages.upsert"), 0, "detach removed the listeners");
  assert.equal(ended, 0, "detach is NOT a teardown — the socket was NOT ended");
  // The host-side teardown ends the socket explicitly.
  const policy2 = new HostStopPolicy({ socket });
  policy2.teardown();
  assert.equal(ended, 1, "the HOST teardown ends the socket");
  assert.equal(policy2.tornDown, true);
});

// ===========================================================================
// L4 — BOUNDED RECONNECT + LOGOUT + KEY DELETION + TEARDOWN
// ===========================================================================

test("P16C-L4: bounded reconnect (budget exhaustion is an EXPLICIT terminal code); logout deletes keys AND ends the socket; a logged-out host never reconnects", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16c-l4-"));
  try {
    const store = new HostKeyStore({ dir: join(dir, "keys"), account: ACCOUNT });
    store.save({ node: { noiseKey: "SYNTHETIC" } });
    const reconnects = [];
    let ended = 0;
    const policy = new HostStopPolicy({
      keyStore: store,
      socket: { end: () => { ended++; } },
      maxReconnects: 2,
      reconnect: (attempt) => reconnects.push(attempt),
    });
    // Stop 1 + stop 2: within budget => reconnect.
    assert.equal(policy.handleBridgeStop(HOST_STOP_CODES.BRIDGE_STOPPED), "reconnecting");
    assert.equal(policy.handleBridgeStop(HOST_STOP_CODES.BRIDGE_STOPPED), "reconnecting");
    assert.deepEqual(reconnects, [1, 2], "the reconnect budget is BOUNDED (2)");
    // Stop 3: budget exhausted => EXPLICIT terminal code (never silent).
    assert.equal(policy.handleBridgeStop(HOST_STOP_CODES.BRIDGE_STOPPED), "terminal");
    assert.equal(policy.terminal, true);
    assert.ok(policy.codes.includes(HOST_STOP_CODES.RECONNECT_BUDGET_EXHAUSTED), "budget exhaustion is an EXPLICIT code");
    assert.equal(reconnects.length, 2, "no reconnect beyond the budget");
    // Logout: key deletion + socket teardown; terminal.
    policy.logout();
    assert.equal(existsSync(store.file), false, "logout DELETES the key material");
    assert.equal(ended, 1, "logout tears the socket down");
    assert.equal(policy.loggedOut, true);
    // A logged-out host NEVER reconnects (the stop stays terminal).
    assert.equal(policy.handleBridgeStop(HOST_STOP_CODES.BRIDGE_STOPPED), "terminal");
    assert.equal(reconnects.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// L5 — SEAM-LESS CONTROL: the host layer UNUSED => bridge semantics hold
// ===========================================================================

test("P16C-L5: seam-less control — with the host lifecycle components UNUSED the bridge semantics are unchanged (the additive host layer is inert)", async () => {
  const turns = [];
  const sent = [];
  const rows = [grant(ALICE, ALICE), grant(ALICE, ALICE, "reply")];
  const receive = createBridge({ account: ACCOUNT, active: () => true, grants: () => rows, turn: (ctx) => { turns.push(ctx); return "ok"; }, send: (...a) => sent.push(a) });
  await receive(event(ALICE));
  await receive(event(ROOM, ALICE));
  assert.equal(turns.length, 1, "the PR#5 bridge semantics hold unchanged (private admitted; group refused without a row)");
  assert.deepEqual(sent, [[ALICE, { text: "OI · ok" }]], "the reply stays in the original chat");
  // The host components are inert by construction: nothing in the
  // bridge path references them (bridge.mjs is PRESERVED byte-identically).
  const src = readFileSync(new URL("./bridge.mjs", import.meta.url), "utf-8");
  assert.equal(src.includes("host-lifecycle"), false);
  assert.equal(src.includes("host-adapter"), false);
});
