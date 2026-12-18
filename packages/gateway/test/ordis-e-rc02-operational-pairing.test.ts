// SPEC-E001 §7 (E-INT-W1) — Tranche E (Multichannel Integration) — E-RC02
// FOCUSED TEST: the OPERATIONAL AUTHENTICATED PAIRING FLOW + the DURABLE
// destination registry + the getMe activation gate.
//
// WHAT THIS TEST PROVES:
//   1. The Gateway exposes an OPERATIONAL authenticated pairing flow:
//      channel.pairing.issue + channel.pairing.redeem (the EXISTING
//      single-use pairing store REUSED — NO test-built provisioning):
//      issue binds the pairing to the AUTHENTICATED host principal (the
//      REAL auth context — NEVER a caller string) and is PRESERVED; the
//      redeem RPC PRESERVES its signature BUT REFUSES to materialise a
//      binding (NO transport-derived external proof — fail closed;
//      E-BC01-R). The VERIFIED binding is materialised ONLY through
//      the INBOUND redemption: an ACTUAL authenticated Telegram message
//      carrying the code (the transport-derived sender + conversation —
//      the possession proof) materialises the binding in the Gateway's
//      OWN binding store and registers the conversation in the
//      adapter's RUNTIME destination registry (the ONLY legal
//      destination source, E-CE10). The single-use + ownership + kind
//      discipline fail closed on BOTH paths.
//   2. The destination registry is DURABLE: a conversation paired BEFORE
//      a restart is a legal destination AFTER the restart (the runtime
//      registry CONTINUES — the in-memory Map stays the hot view; the
//      file is the durable backing).
//   3. The bot credential is VERIFIED (getMe) BEFORE the adapter is
//      declared operational: a failing probe REFUSES the composition
//      EXPLICITLY (the adapter NEVER becomes operational — fail closed);
//      a healthy probe composes.
//   4. The GATEWAY-OWNED ownership gate is WIRED into redemption: a held
//      gate REFUSES the redemption (fail closed); the released gate lets
//      it through.
//
// DISCLOSURE: the transport is the CONTROLLED TRANSPORT DOUBLE (the
// AUTHORIZED development-only seam) — NOT real-platform validation. No
// real credentials exist in this environment; production_cutover:
// BLOCKED. The provider seed is a DUMMY endpoint (NO chat turn runs in
// this file — the cognitive path is the central witness's concern).
//
// NO conditional skips. Every wait is BOUNDED (the file never hangs).
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../src/gateway.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";
import {
  PairingStore as ChannelPairingStore,
  deriveBindingKey,
  KNOWN_PRIVATE_CHANNEL_KINDS,
  ExclusivePairingOwnershipGate,
} from "../src/ordis-pairing.ts";
import { normalizeChannelInbound } from "../src/ordis-channels.ts";

// ============================================================================
// Constants (fabricated — NOT real credentials)
// ============================================================================

const TOKEN = "TEST-BOT-CREDENTIAL-e-rc02"; // fabricated, NOT a real credential
const INSTANCE = "e-rc02-instance";
const PRINCIPAL = "admin";
const CONV_A = "chat-rc02-a";
const CONV_B = "chat-rc02-b";
const CONV_C = "chat-rc02-c";

const PORT_A = 19791; // the operational pairing rig
const PORT_B = 19792; // the restart-durability rig
const PORT_C = 19793; // the getMe-gating rig

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-e-rc02-" + tag + "-"));
  tmps.push(d);
  return d;
}

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/** The authenticated HTTP RPC helper (the REAL authenticated surface). */
async function rpc(port: number, method: string, params: Record<string, unknown> = {}): Promise<{ ok: boolean; result?: any; error?: string }> {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close", authorization: "Bearer rc02-token" };
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/rpc", { method: "POST", headers, body: JSON.stringify({ method, params }) });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; error?: string };
      return { ok: Boolean(body && body.ok), result: body ? body.result : undefined, error: body ? body.error : undefined };
    } catch (err) {
      lastErr = err;
      const code = (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? "";
      if (code !== "ECONNRESET" && code !== "ECONNREFUSED" && code !== "EPIPE") throw err;
      await sleep(100);
    }
  }
  throw lastErr;
}

/** Seed the persisted gateway files (the existing-witness pattern). The
 *  provider seed is a DUMMY endpoint — NO chat turn runs in this file. */
function seedGatewayFiles(dir: string) {
  const settings = {
    providers: [{
      id: "e-rc02prov",
      name: "e-rc02prov",
      baseUrl: "http://127.0.0.1:9/v1",
      models: [{ id: "e-rc02model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "e-rc02prov", modelId: "e-rc02model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** The REAL Gateway with the committed telegram composition (the SAME
 *  startGateway discipline the central witness uses). */
async function startGateway(dir: string, port: number, transport: ControlledTelegramTransport) {
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "rc02-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: PRINCIPAL,
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 8 },
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    telegram: {
      developmentOnly: true,
      botToken: TOKEN,
      pollIntervalMs: 0, // MANUAL pollOnce only (deterministic)
      adapterInstanceId: INSTANCE,
      capabilitiesAllowlist: ["receive.inbound", "send.outbound"],
      transportOverride: transport,
    },
  }, dir);
  await gw.start();
  return gw;
}

// ============================================================================
// 1. THE OPERATIONAL AUTHENTICATED PAIRING FLOW (issue + redeem RPCs)
// ============================================================================

test("E-RC02: the OPERATIONAL authenticated pairing flow — issue through the REAL Gateway RPC surface + the INBOUND redemption materialises a VERIFIED binding in the Gateway's OWN binding store + registers the conversation in the RUNTIME destination registry (the redeem RPC REFUSES to materialise — no external transport proof, E-BC01-R); single-use; ownership + kind refusals fail closed", async (t) => {
  const dir = tmpDir("flow");
  const transport = new ControlledTelegramTransport({ transportId: "e-rc02-flow-transport" });
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir);
  gw = await startGateway(dir, PORT_A, transport);
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed (developmentOnly opt-in + the governed plane + the getMe verification)");

  // ---- ISSUE: an authenticated host principal issues a single-use
  // pairing for the conversation (the key is runtime-derived over the
  // adapter instance — the channel NEVER chooses it). ----
  const issueRes = await rpc(PORT_A, "channel.pairing.issue", { conversationId: CONV_A });
  assert.equal(issueRes.ok, true, "the issue RPC succeeds through the REAL authenticated surface");
  const issued = issueRes.result as { pairingId?: string; canonicalKey?: string; boundPrincipalId?: string; channelKind?: string; expiresAt?: number };
  assert.ok(issued.pairingId && issued.pairingId.length > 0, "the issue returns the single-use pairing id (the one-time code)");
  assert.equal(issued.boundPrincipalId, PRINCIPAL, "the pairing is bound to the AUTHENTICATED host principal (the REAL auth context — NEVER a caller string)");
  assert.equal(issued.channelKind, "private", "the host-decided channelKind defaults to private");
  const key = deriveBindingKey("telegram", INSTANCE, CONV_A);
  assert.equal(issued.canonicalKey, key.canonical, "the canonical key is the runtime-derived namespaced key");
  assert.ok(Number.isFinite(issued.expiresAt), "the pairing carries an expiry (durable single-use)");

  // ---- REDEEM — THE RPC PATH REFUSES TO MATERIALISE (E-BC01-R): the
  // host-side RPC has NO transport-derived external proof (admin
  // authentication alone does NOT prove control of the external
  // identity) => it FAILS CLOSED (explicit + audited): NO binding, NO
  // registry entry, and the pairing is NOT consumed. ----
  const redeemRes = await rpc(PORT_A, "channel.pairing.redeem", { pairingId: issued.pairingId });
  assert.equal(redeemRes.ok, false, "the RPC redeem REFUSES to materialise a binding (no external transport proof — fail closed)");
  assert.match(String(redeemRes.error ?? ""), /no external transport proof|INBOUND redemption/i, "the refusal is explicit");
  assert.equal(gw.ordis.channelBindings.requireVerified(key.canonical), null, "the refused RPC redeem materialises NO binding");
  assert.equal(adapter.resolveDestination(CONV_A), null, "the refused RPC redeem registers NO conversation");

  // ---- THE INBOUND REDEMPTION (the UNIQUE operational redemption mode
  // — E-BC01-R): the user SENDS the single-use code through an ACTUAL
  // authenticated Telegram message; the transport reveals the TRUE
  // sender + conversation (the possession proof); the VERIFIED binding
  // materialises in the Gateway's OWN binding store + the conversation
  // becomes a LEGAL destination in the RUNTIME registry. ----
  transport.enqueue({ updateId: 71010, messageId: 81010, text: issued.pairingId, chat: { id: CONV_A, type: "private" }, externalSenderRef: CONV_A });
  const poll = await adapter.pollOnce();
  assert.deepEqual(
    { fetched: poll.fetched, processed: poll.processed, duplicates: poll.duplicates, refused: poll.refused },
    { fetched: 1, processed: 1, duplicates: 0, refused: 0 },
    "the code message is consumed by the INBOUND redemption (it NEVER traverses the governed seam)",
  );

  // ---- INDEPENDENT VALIDATION (the DURABLE artifacts, NEVER a return
  // value as proof): the binding in the Gateway's OWN store + the
  // registry entry + the DURABLE registry FILE. ----
  const durableBinding = gw.ordis.channelBindings.requireVerified(key.canonical);
  assert.ok(durableBinding && durableBinding.state === "verified" && durableBinding.principalId === PRINCIPAL, "the INBOUND redemption materialises the VERIFIED binding in the Gateway's OWN binding store (cross-channel continuity E-02)");
  const entry = adapter.resolveDestination(CONV_A);
  assert.ok(entry && entry.conversationId === CONV_A && entry.channelId === key.canonical, "the conversation IS in the RUNTIME registry (the ONLY legal destination source, E-CE10)");
  const registryFile = join(dir, "telegram-conversations.json");
  assert.ok(existsSync(registryFile), "the destination registry is persisted DURABLY (the file exists)");
  const registryRaw = JSON.parse(readFileSync(registryFile, "utf8")) as { conversations: Array<Record<string, unknown>> };
  assert.ok(registryRaw.conversations.some((c) => c.conversationId === CONV_A && c.channelId === key.canonical), "the durable registry FILE carries the paired conversation");

  // ---- SINGLE-USE (BOTH paths): the SAME code again REFUSES through
  // the transport (durable consumption marker — an expired/consumed
  // pairing NEVER produces a verified binding); the RPC redeem of the
  // consumed pairing ALSO refuses. ----
  transport.enqueue({ updateId: 71020, messageId: 81020, text: issued.pairingId, chat: { id: CONV_A, type: "private" }, externalSenderRef: CONV_A });
  const poll2 = await adapter.pollOnce();
  assert.equal(poll2.processed, 0, "the consumed code is NOT processed");
  assert.equal(poll2.refused, 1, "the consumed code REFUSES (deterministic; audited + acked)");
  const redeem2 = await rpc(PORT_A, "channel.pairing.redeem", { pairingId: issued.pairingId });
  assert.equal(redeem2.ok, false, "the pairing is SINGLE-USE (the RPC redeem of the consumed pairing refuses too)");
  assert.match(String(redeem2.error ?? ""), /consumed|already|no external transport proof/i, "the refusal is explicit");

  // ---- ONE ACTIVE PAIRING PER KEY: a second issue for the SAME
  // conversation (before redemption) refuses. ----
  const issueB1 = await rpc(PORT_A, "channel.pairing.issue", { conversationId: CONV_B });
  assert.equal(issueB1.ok, true, "the first issue for CONV_B succeeds");
  const issueB2 = await rpc(PORT_A, "channel.pairing.issue", { conversationId: CONV_B });
  assert.equal(issueB2.ok, false, "a SECOND ACTIVE pairing for the same canonical key refuses");

  // ---- UNKNOWN PAIRING: refuses (a pairing NEVER materialises a
  // binding it was not issued for). ----
  const redeemUnknown = await rpc(PORT_A, "channel.pairing.redeem", { pairingId: "no-such-pairing" });
  assert.equal(redeemUnknown.ok, false, "an unknown pairingId refuses");
  assert.match(String(redeemUnknown.error ?? ""), /unknown pairingId/i, "the refusal is explicit");

  // ---- KIND REFUSAL (E-N05): a group pairing REFUSES at redemption
  // BEFORE the pairing is consumed (the first integration registers
  // PRIVATE conversations ONLY); NO binding materialises. ----
  const issueC = await rpc(PORT_A, "channel.pairing.issue", { conversationId: CONV_C, channelKind: "group" });
  assert.equal(issueC.ok, true, "the issue accepts the host-decided kind (the refusal lives at redemption)");
  const redeemC = await rpc(PORT_A, "channel.pairing.redeem", { pairingId: (issueC.result as { pairingId?: string }).pairingId });
  assert.equal(redeemC.ok, false, "a group pairing REFUSES at redemption (E-N05; never defaulted to private)");
  assert.match(String(redeemC.error ?? ""), /NOT private|fail closed/i, "the refusal is explicit");
  const keyC = deriveBindingKey("telegram", INSTANCE, CONV_C);
  assert.equal(gw.ordis.channelBindings.requireVerified(keyC.canonical), null, "NO binding materialises for the refused group pairing");
});

// ============================================================================
// 2. THE DURABLE DESTINATION REGISTRY (the conversation CONTINUES after a
//    restart — the witness restart evidence)
// ============================================================================

test("E-RC02: a conversation paired BEFORE a restart is a legal destination AFTER the restart (the RUNTIME registry CONTINUES; the unregistered destination still refuses)", async (t) => {
  const dir = tmpDir("restart");
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir);

  // ---- the pairing BEFORE the restart (the operational flow: issue —
  // PRESERVED; + the INBOUND redemption — E-BC01-R, the UNIQUE
  // operational mode). ----
  const transport1 = new ControlledTelegramTransport({ transportId: "e-rc02-restart-transport-1" });
  gw = await startGateway(dir, PORT_B, transport1);
  const issueRes = await rpc(PORT_B, "channel.pairing.issue", { conversationId: CONV_A });
  assert.equal(issueRes.ok, true, "the issue succeeds on the first instance");
  const issued = issueRes.result as { pairingId?: string };
  const adapter1 = gw.telegramAdapter;
  assert.ok(adapter1, "the telegram channel IS composed on the first instance");
  transport1.enqueue({ updateId: 71030, messageId: 81030, text: issued.pairingId as string, chat: { id: CONV_A, type: "private" }, externalSenderRef: CONV_A });
  const pollPre = await adapter1.pollOnce();
  assert.equal(pollPre.processed, 1, "the code message is consumed by the INBOUND redemption (the first instance)");
  const key = deriveBindingKey("telegram", INSTANCE, CONV_A);
  assert.ok(gw.telegramAdapter.resolveDestination(CONV_A), "the conversation is registered before the restart");
  await gw.stop();
  gw = null;

  // ---- THE REAL RESTART: the reconstruction over the SAME dataDir. ----
  const transport2 = new ControlledTelegramTransport({ transportId: "e-rc02-restart-transport-2" });
  gw = await startGateway(dir, PORT_B, transport2);
  const adapter2 = gw.telegramAdapter;
  assert.ok(adapter2, "the telegram channel IS composed after the restart");
  // (i) the registry CONTINUES: the conversation paired before the
  //     restart is STILL a legal destination (the durable backing was
  //     reloaded at construction — the in-memory Map is the hot view).
  const entry2 = adapter2.resolveDestination(CONV_A);
  assert.ok(entry2 && entry2.conversationId === CONV_A && entry2.channelId === key.canonical, "the conversation paired BEFORE the restart IS a legal destination AFTER it (the registry CONTINUES)");
  // (ii) the VERIFIED binding SURVIVES (the frozen store is durable).
  const b2 = gw.ordis.channelBindings.requireVerified(key.canonical);
  assert.ok(b2 && b2.state === "verified" && b2.principalId === PRINCIPAL, "the verified binding SURVIVES the restart");
  // (iii) the destination is OPERATIONAL after the restart: the gated
  //     dispatch reaches the transport (the runtime-determined
  //     destination + the CURRENT verified binding at execution time).
  //     E-BC03: the gate CONSUMES the durable delivery identity — the
  //     ledger's EXCLUSIVE dispatch claim is reserved FIRST (the
  //     conversational_reply correlation requires the PERSISTED inbound
  //     event; the anchor event rides the SAME verified binding).
  const anchor = gw.presence.eventLog.append(normalizeChannelInbound({ binding: b2, text: "post-restart probe", dedupKey: "e-rc02-restart-anchor-1" }));
  const claimRec = adapter2.outboundLedger.reserve({
    kind: "conversational_reply",
    authorizedDestination: "telegram:" + INSTANCE + ":" + CONV_A,
    content: "post-restart probe",
    inboundEventId: anchor.eventId,
  });
  const dispatch = await adapter2.dispatchThroughGate({ conversationId: CONV_A, text: "post-restart probe", deliveryId: claimRec.deliveryId });
  assert.equal(dispatch.accepted, true, "the post-restart gated dispatch is accepted (the destination is OPERATIONAL after the restart)");
  assert.equal(transport2.sends().length, 1, "EXACTLY ONE transport send (the post-restart probe)");
  assert.equal(transport2.sends()[0].destination, CONV_A, "the send rides the runtime-resolved destination");
  // (iii-b) E-BC03: an UNKNOWN deliveryId is UNREACHABLE through the
  //     gate (the durable delivery identity is REQUIRED — fail closed).
  await assert.rejects(
    () => adapter2.dispatchThroughGate({ conversationId: CONV_A, text: "unclaimed", deliveryId: "delivery-never-reserved" }),
    /ACTIVE exclusive dispatch claim|unclaimed/i,
    "the unclaimed delivery refuses at the gate (E-BC03)",
  );
  assert.equal(transport2.sends().length, 1, "the refused unclaimed dispatch performed NO transport send");
  // (iv) an UNREGISTERED destination still refuses after the restart
  //     (E-CE10 — the registry is the ONLY legal destination source).
  await assert.rejects(
    () => adapter2.dispatchThroughGate({ conversationId: "chat-ghost", text: "leak", deliveryId: "delivery-ghost" }),
    /NOT in the runtime registry/i,
    "the unregistered destination refuses after the restart (E-CE10)",
  );
});

// ============================================================================
// 3. THE getMe ACTIVATION GATE (the credential is verified BEFORE the
//    adapter is declared operational — fail closed)
// ============================================================================

test("E-RC02: the getMe credential verification gates the operational activation — a failing probe REFUSES the composition EXPLICITLY (the adapter NEVER becomes operational); a healthy probe composes", async (t) => {
  const dir = tmpDir("getme");
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir);

  // ---- the FAILING credential probe (bad token): the composition
  // REFUSES EXPLICITLY — the adapter is NEVER composed/started (the
  // telegramAdapter getter stays NULL; inbound + outbound are
  // unreachable — fail closed). The gateway ITSELF keeps running (the
  // refusal is explicit, never implicit). ----
  const transportBad = new ControlledTelegramTransport({ transportId: "e-rc02-getme-bad" });
  transportBad.failNextGetMe("bad token (controlled fault)");
  gw = await startGateway(dir, PORT_C, transportBad);
  assert.equal(gw.telegramAdapter, null, "a failing getMe probe REFUSES the composition (the adapter NEVER becomes operational — fail closed)");
  // the gateway stays alive (the refusal is explicit + observational).
  const selfInfo = await rpc(PORT_C, "self.info");
  assert.equal(selfInfo.ok, true, "the gateway keeps running after the explicit composition refusal");

  // ---- the RESTART with a HEALTHY probe: the composition succeeds and
  // the adapter is declared operational (the credential identity is
  // verified + recorded). ----
  await gw.stop();
  gw = null;
  const transportGood = new ControlledTelegramTransport({ transportId: "e-rc02-getme-good" });
  gw = await startGateway(dir, PORT_C, transportGood);
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the healthy probe composes the channel (the credential verification passes)");
  assert.equal(adapter.credentialVerified, true, "the adapter IS credential-verified (the operational precondition holds)");
  assert.equal(adapter.running, true, "the adapter IS running (the plugin lifecycle started it AFTER the verification)");
});

// ============================================================================
// 4. THE GATEWAY-OWNED OWNERSHIP GATE (wired into redemption — fail
//    closed) + the channelKind envelope accessor
// ============================================================================

test("E-RC02: the GATEWAY-OWNED ownership gate is wired into redemption — a held gate REFUSES the redemption (fail closed); the released gate lets it through; the channelKind envelope accessor reads the host-decided kind", () => {
  const dir = tmpDir("gate");
  const gate = new ExclusivePairingOwnershipGate();
  const store = new ChannelPairingStore({ stateDir: dir, now: () => 1000, ownershipGate: gate });
  const key = deriveBindingKey("telegram", "inst-rc02", "42");
  const p = store.issue({ key, boundPrincipalId: "principal-rc02", channelKind: "private", ttlMs: 60_000 });
  assert.equal(store.channelKindFor(p.pairingId), "private", "the channelKind envelope accessor reads the host-decided kind");
  assert.equal(store.channelKindFor("no-such-pairing"), null, "an unknown pairing yields null");

  // the exclusive ownership: a SECOND concurrent acquisition refuses.
  const token = gate.tryAcquire();
  assert.ok(typeof token === "string" && token.length > 0, "the first acquisition yields the ownership token");
  assert.equal(gate.tryAcquire(), null, "a SECOND concurrent acquisition REFUSES (exclusive ownership)");

  // the held gate REFUSES the redemption (fail closed).
  assert.throws(
    () => store.redeem(p.pairingId, { redeemedBy: "host-actor" }),
    /ownership gate|another owner/i,
    "the held ownership gate REFUSES the redemption (fail closed)",
  );
  // the released gate lets it through.
  gate.release(token);
  const binding = store.redeem(p.pairingId, { redeemedBy: "host-actor" });
  assert.equal(binding.state, "verified", "the released gate lets the redemption through");
  assert.equal(binding.principalId, "principal-rc02", "the binding is bound to the issued principal");
  // releasing a foreign token NEVER releases the lock (the owner token
  // is compared — a mismatched release is a no-op).
  const token2 = gate.tryAcquire();
  gate.release("foreign-token");
  assert.equal(gate.tryAcquire(), null, "a foreign release NEVER releases the ownership");
  gate.release(token2 as string);
  assert.ok(typeof gate.tryAcquire() === "string", "the owner's release frees the ownership");
});