// SPEC-E001 — Tranche E (Multichannel Integration) — E-BC01 FOCUSED TEST:
// EXTERNAL_IDENTITY_OWNERSHIP_PROOF — the pairing redemption must prove
// that the requester CONTROLS the external Telegram identity being
// associated: the redemption derives the sender + conversation FROM THE
// TRANSPORT (an actual authenticated Telegram message), NEVER a
// caller-supplied conversationId.
//
// WHAT THIS TEST PROVES:
//   1. A pairing challenge redeemed THROUGH an actual authenticated
//      Telegram message materialises the VERIFIED binding from the
//      TRANSPORT-DERIVED identity (sender + conversation); the code
//      message is CONSUMED by the redemption (it NEVER traverses the
//      governed conversational seam).
//   2. A caller-supplied conversationId WITHOUT transport possession
//      NEVER materialises a binding: the code sent from a DIFFERENT
//      transport conversation is REFUSED (no binding; the pairing
//      stays outstanding — the refusal does NOT consume it).
//   3. Fail-closed: an unknown/expired/consumed code, a GROUP transport
//      shape and a group-kind pairing NEVER materialise a binding.
//   4. The SECOND principal is verified through an AUTHENTICATED
//      INGRESS: the second OI principal (a paired device) is REFUSED
//      the pairing RPC surface (the unmapped fail-closed device
//      discipline stands); the second EXTERNAL identity cannot bind the
//      first identity's conversation, and its OWN inbound pairing
//      resolves to ITS OWN transport-proven identity (no
//      cross-resolution).
//
// DISCLOSURE: the transport is the CONTROLLED TRANSPORT DOUBLE (the
// AUTHORIZED development-only seam) — NOT real-platform validation.
// The provider seed is a DUMMY endpoint (NO chat turn runs in this
// file). NO conditional skips. Every wait is BOUNDED.
// Node --experimental-strip-types: NO enums, NO namespaces, NO
// constructor parameter properties.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Gateway } from "../src/gateway.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";
import { deriveBindingKey } from "../src/ordis-pairing.ts";

// ============================================================================
// Constants (fabricated — NOT real credentials)
// ============================================================================

const TOKEN = "TEST-BOT-CREDENTIAL-e-bc01"; // fabricated, NOT a real credential
const GATEWAY_TOKEN = "bc01-token";
const INSTANCE = "e-bc01-instance";
const PRINCIPAL = "admin";
const CONV_A = "chat-bc01-a";
const CONV_B = "chat-bc01-b";
const CONV_G = "chat-bc01-groupkind";
const CONV_U = "chat-bc01-unknown";
const CONV_V = "chat-bc01-groupchat";
const CONV_E = "chat-bc01-expired";

const PORT_FLOW = 19841; // the inbound-redemption rig
const PORT_MISMATCH = 19842; // the mismatch rig
const PORT_FAIL = 19843; // the fail-closed rig
const PORT_SECOND = 19844; // the second-principal rig
const PORT_RPC_BYPASS = 19845; // the direct-RPC-refusal rig (E-BC01-R)

const DEVICE_SECRET = "device-secret-e-bc01-second"; // fabricated, NOT a real credential

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-e-bc01-" + tag + "-"));
  tmps.push(d);
  return d;
}

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/** The authenticated HTTP RPC helper (the REAL authenticated surface). */
async function rpc(port: number, method: string, params: Record<string, unknown> = {}, bearer: string = GATEWAY_TOKEN): Promise<{ ok: boolean; result?: any; error?: string }> {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close", authorization: "Bearer " + bearer };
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
      id: "e-bc01prov",
      name: "e-bc01prov",
      baseUrl: "http://127.0.0.1:9/v1",
      models: [{ id: "e-bc01model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "e-bc01prov", modelId: "e-bc01model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** Seed the SECOND OI principal as a PAIRED DEVICE — the EXISTING device
 *  pairing store the Gateway loads (the host-derived deviceId principal;
 *  the secret is hashed at rest exactly like the REAL device pairing
 *  redemption stores it). Fabricated — NOT a real credential. */
function seedSecondPrincipalDevice(dir: string) {
  const pairingDir = join(dir, "pairing");
  mkdirSync(pairingDir, { recursive: true });
  const rec = {
    id: "device-second-bc01",
    name: "second principal device (e-bc01)",
    kind: "local",
    scopes: ["read", "write"],
    secretHash: createHash("sha256").update(DEVICE_SECRET).digest("hex"),
    pairedAt: 1,
  };
  writeFileSync(join(pairingDir, "devices.json"), JSON.stringify([rec]));
}

/** The REAL Gateway with the committed telegram composition (the SAME
 *  startGateway discipline the E-RC02 rig uses). */
async function startGateway(dir: string, port: number, transport: ControlledTelegramTransport) {
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: GATEWAY_TOKEN,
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
// 1. THE INBOUND-TRIGGERED REDEMPTION (the possession proof)
// ============================================================================

test("E-BC01: a pairing challenge redeemed THROUGH an ACTUAL authenticated Telegram message materialises the VERIFIED binding from the TRANSPORT-DERIVED identity; the code message is CONSUMED (NO governed turn); the pairing stays SINGLE-USE", async (t) => {
  const dir = tmpDir("flow");
  const transport = new ControlledTelegramTransport({ transportId: "e-bc01-flow-transport" });
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir);
  gw = await startGateway(dir, PORT_FLOW, transport);
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed (developmentOnly opt-in + the governed plane)");

  // ---- ISSUE (the authenticated host surface): the single-use
  // challenge. The caller-supplied conversationId is the intended
  // NAMESPACE ONLY — NOT a possession proof. ----
  const issueRes = await rpc(PORT_FLOW, "channel.pairing.issue", { conversationId: CONV_A });
  assert.equal(issueRes.ok, true, "the issue RPC succeeds through the REAL authenticated surface");
  const issued = issueRes.result as { pairingId?: string; canonicalKey?: string; boundPrincipalId?: string };
  assert.ok(issued.pairingId && issued.pairingId.length > 0, "the issue returns the single-use pairing code");
  assert.equal(issued.boundPrincipalId, PRINCIPAL, "the pairing is bound to the AUTHENTICATED host principal (the REAL auth context — NEVER a caller string)");
  const key = deriveBindingKey("telegram", INSTANCE, CONV_A);
  assert.equal(issued.canonicalKey, key.canonical, "the canonical key is the runtime-derived namespaced key");

  // BEFORE any transport observation: NO binding exists (the
  // caller-supplied conversationId alone materialises NOTHING).
  assert.equal(gw.ordis.channelBindings.requireVerified(key.canonical), null, "the caller-supplied conversationId alone materialises NO binding");

  // ---- REDEMPTION THROUGH an ACTUAL authenticated Telegram message:
  // the user SENDS the single-use code; the transport reveals the TRUE
  // sender + conversation (the possession proof). ----
  transport.enqueue({ updateId: 70010, messageId: 80010, text: issued.pairingId as string, chat: { id: CONV_A, type: "private" }, externalSenderRef: CONV_A });
  const poll = await adapter.pollOnce();
  assert.deepEqual(
    { fetched: poll.fetched, processed: poll.processed, duplicates: poll.duplicates, refused: poll.refused },
    { fetched: 1, processed: 1, duplicates: 0, refused: 0 },
    "the code message traverses the composed inbound path and is consumed",
  );

  // The VERIFIED binding materialises from the TRANSPORT identity.
  const binding = gw.ordis.channelBindings.requireVerified(key.canonical);
  assert.ok(binding && binding.state === "verified" && binding.principalId === PRINCIPAL, "the VERIFIED binding materialises in the Gateway's OWN binding store (the transport-proven identity)");
  assert.equal(binding.channelId, key.canonical, "the binding channelId is the namespaced canonical key");
  // The conversation is a LEGAL destination + the registry is DURABLE.
  const entry = adapter.resolveDestination(CONV_A);
  assert.ok(entry && entry.conversationId === CONV_A && entry.channelId === key.canonical, "the conversation IS in the RUNTIME destination registry");
  assert.ok(existsSync(join(dir, "telegram-conversations.json")), "the destination registry is persisted DURABLY");
  const registryRaw = JSON.parse(readFileSync(join(dir, "telegram-conversations.json"), "utf8")) as { conversations: Array<Record<string, unknown>> };
  assert.ok(registryRaw.conversations.some((c) => c.conversationId === CONV_A && c.channelId === key.canonical), "the durable registry FILE carries the transport-proven conversation");
  // The code message NEVER traversed the governed conversational seam:
  // NO reply send (the dummy provider was NEVER reached).
  assert.equal(transport.sends().length, 0, "the code message is CONSUMED by the redemption — NO governed turn, NO reply send");

  // ---- SINGLE-USE through the transport: the SAME code again
  // REFUSES (the durable consumption marker). ----
  transport.enqueue({ updateId: 70020, messageId: 80020, text: issued.pairingId as string, chat: { id: CONV_A, type: "private" }, externalSenderRef: CONV_A });
  const poll2 = await adapter.pollOnce();
  assert.equal(poll2.processed, 0, "the consumed code is NOT processed");
  assert.equal(poll2.refused, 1, "the consumed code REFUSES (deterministic; audited + acked)");
  assert.equal(transport.sends().length, 0, "the refused code performed NO transport send");
  // The RPC redeem is ALSO refused (E-BC01-R: the host-side path has NO
  // external transport proof => it NEVER materialises a binding; the
  // single-use discipline spans BOTH paths).
  const redeemRes = await rpc(PORT_FLOW, "channel.pairing.redeem", { pairingId: issued.pairingId });
  assert.equal(redeemRes.ok, false, "the RPC redeem REFUSES too (no external transport proof — one fail-closed discipline)");
});

// ============================================================================
// 2. THE MISMATCH (the caller-supplied conversationId is NOT the trusted
//    destination — the transport decides)
// ============================================================================

test("E-BC01: a caller-supplied conversationId WITHOUT transport possession NEVER materialises a binding — the code sent from a DIFFERENT transport conversation is REFUSED (no binding; the pairing stays outstanding) and the INTENDED conversation can still prove possession afterwards", async (t) => {
  const dir = tmpDir("mismatch");
  const transport = new ControlledTelegramTransport({ transportId: "e-bc01-mismatch-transport" });
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir);
  gw = await startGateway(dir, PORT_MISMATCH, transport);
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed");

  const issueRes = await rpc(PORT_MISMATCH, "channel.pairing.issue", { conversationId: CONV_A });
  assert.equal(issueRes.ok, true, "the issue succeeds");
  const issued = issueRes.result as { pairingId?: string };
  const keyA = deriveBindingKey("telegram", INSTANCE, CONV_A);
  const keyB = deriveBindingKey("telegram", INSTANCE, CONV_B);

  // ---- The code arrives from a DIFFERENT transport conversation
  // (CONV_B): the intended namespace (CONV_A) is NOT confirmed by the
  // transport => NO possession proof => REFUSED, NO binding. ----
  transport.enqueue({ updateId: 70010, messageId: 80010, text: issued.pairingId as string, chat: { id: CONV_B, type: "private" }, externalSenderRef: CONV_B });
  const poll = await adapter.pollOnce();
  assert.deepEqual(
    { fetched: poll.fetched, processed: poll.processed, duplicates: poll.duplicates, refused: poll.refused },
    { fetched: 1, processed: 0, duplicates: 0, refused: 1 },
    "the mismatched code is REFUSED (deterministic; audited + acked)",
  );
  assert.equal(gw.ordis.channelBindings.requireVerified(keyA.canonical), null, "NO binding materialises for the intended namespace (NO possession proof)");
  assert.equal(gw.ordis.channelBindings.requireVerified(keyB.canonical), null, "NO binding materialises for the mismatched transport conversation either");
  assert.equal(adapter.resolveDestination(CONV_A), null, "the intended conversation is NOT registered");
  assert.equal(adapter.resolveDestination(CONV_B), null, "the mismatched conversation is NOT registered");

  // ---- The refusal does NOT consume the pairing: the INTENDED
  // conversation proves possession afterwards. ----
  transport.enqueue({ updateId: 70020, messageId: 80020, text: issued.pairingId as string, chat: { id: CONV_A, type: "private" }, externalSenderRef: CONV_A });
  const poll2 = await adapter.pollOnce();
  assert.equal(poll2.processed, 1, "the code from the INTENDED conversation is processed");
  assert.equal(poll2.refused, 0, "the intended-conversation redemption succeeds");
  const binding = gw.ordis.channelBindings.requireVerified(keyA.canonical);
  assert.ok(binding && binding.state === "verified" && binding.principalId === PRINCIPAL, "the VERIFIED binding materialises ONLY for the transport-proven conversation");
});

// ============================================================================
// 3. THE FAIL-CLOSED FAMILY (unknown / expired / consumed / group shape /
//    group-kind pairing — NO binding EVER materialises)
// ============================================================================

test("E-BC01: fail-closed — an unknown code, an expired code, a GROUP transport shape and a group-kind pairing NEVER materialise a binding", async (t) => {
  const dir = tmpDir("failclosed");
  const transport = new ControlledTelegramTransport({ transportId: "e-bc01-failclosed-transport" });
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir);
  gw = await startGateway(dir, PORT_FAIL, transport);
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed");

  // ---- (a) UNKNOWN code: a message carrying NO outstanding pairing
  // code is UNAFFECTED by the recognition (the normal path) and the
  // unregistered conversation REFUSES — NO binding materialises. ----
  transport.enqueue({ updateId: 70010, messageId: 80010, text: "definitely-not-an-outstanding-pairing-code", chat: { id: CONV_U, type: "private" }, externalSenderRef: CONV_U });
  const pollU = await adapter.pollOnce();
  assert.equal(pollU.refused, 1, "the unknown-code message from an UNREGISTERED conversation refuses (the normal path is unaffected)");
  assert.equal(adapter.resolveDestination(CONV_U), null, "the unknown-code conversation is NOT registered");
  assert.equal(gw.ordis.channelBindings.requireVerified(deriveBindingKey("telegram", INSTANCE, CONV_U).canonical), null, "an unknown code materialises NO binding");

  // ---- (b) EXPIRED code: the single-use pairing expired => the
  // redemption REFUSES — NO binding. ----
  const issueE = await rpc(PORT_FAIL, "channel.pairing.issue", { conversationId: CONV_E, ttlMs: 5 });
  assert.equal(issueE.ok, true, "the issue succeeds");
  const issuedE = issueE.result as { pairingId?: string };
  await sleep(25); // the challenge expires (bounded)
  transport.enqueue({ updateId: 70020, messageId: 80020, text: issuedE.pairingId as string, chat: { id: CONV_E, type: "private" }, externalSenderRef: CONV_E });
  const pollE = await adapter.pollOnce();
  assert.equal(pollE.refused, 1, "the expired code REFUSES (fail closed)");
  assert.equal(pollE.processed, 0, "the expired code is NOT processed");
  assert.equal(gw.ordis.channelBindings.requireVerified(deriveBindingKey("telegram", INSTANCE, CONV_E).canonical), null, "an expired pairing NEVER produces a verified binding");

  // ---- (c) GROUP transport shape: a group chat is refused at the
  // kind isolation BEFORE any pairing recognition — NO binding. ----
  const issueV = await rpc(PORT_FAIL, "channel.pairing.issue", { conversationId: CONV_V });
  assert.equal(issueV.ok, true, "the issue succeeds");
  const issuedV = issueV.result as { pairingId?: string };
  transport.enqueue({ updateId: 70030, messageId: 80030, text: issuedV.pairingId as string, chat: { id: CONV_V, type: "group" }, externalSenderRef: CONV_V });
  const pollV = await adapter.pollOnce();
  assert.equal(pollV.refused, 1, "a group chat carrying the code REFUSES at the kind isolation (E-N05)");
  assert.equal(gw.ordis.channelBindings.requireVerified(deriveBindingKey("telegram", INSTANCE, CONV_V).canonical), null, "a group transport shape materialises NO binding");

  // ---- (d) GROUP-KIND pairing (E-N05): the host-decided kind is
  // group => the inbound redemption REFUSES BEFORE the pairing is
  // consumed — NO binding. ----
  const issueG = await rpc(PORT_FAIL, "channel.pairing.issue", { conversationId: CONV_G, channelKind: "group" });
  assert.equal(issueG.ok, true, "the issue accepts the host-decided kind (the refusal lives at redemption)");
  const issuedG = issueG.result as { pairingId?: string };
  transport.enqueue({ updateId: 70040, messageId: 80040, text: issuedG.pairingId as string, chat: { id: CONV_G, type: "private" }, externalSenderRef: CONV_G });
  const pollG = await adapter.pollOnce();
  assert.equal(pollG.refused, 1, "a group-kind pairing REFUSES at the inbound redemption (E-N05; never defaulted to private)");
  assert.equal(gw.ordis.channelBindings.requireVerified(deriveBindingKey("telegram", INSTANCE, CONV_G).canonical), null, "a group-kind pairing materialises NO binding");
});

// ============================================================================
// 4. THE SECOND PRINCIPAL THROUGH AN AUTHENTICATED INGRESS
// ============================================================================

test("E-BC01: the SECOND principal is verified through an AUTHENTICATED INGRESS — the second OI principal (paired device) is REFUSED the pairing surface; the second EXTERNAL identity cannot bind the first identity's conversation; its OWN inbound pairing resolves to ITS OWN transport-proven identity (no cross-resolution)", async (t) => {
  const dir = tmpDir("second");
  const transport = new ControlledTelegramTransport({ transportId: "e-bc01-second-transport" });
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir);
  seedSecondPrincipalDevice(dir);
  gw = await startGateway(dir, PORT_SECOND, transport);
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed");
  const keyA = deriveBindingKey("telegram", INSTANCE, CONV_A);
  const keyB = deriveBindingKey("telegram", INSTANCE, CONV_B);

  // ---- (a) the SECOND OI principal (the paired device — the
  // host-derived deviceId principal) through the AUTHENTICATED RPC
  // surface: the pairing methods are UNMAPPED => the "*" fail-closed
  // device discipline stands (host-side acts ONLY). ----
  const devIssue = await rpc(PORT_SECOND, "channel.pairing.issue", { conversationId: CONV_A }, DEVICE_SECRET);
  assert.equal(devIssue.ok, false, "the pairing issue RPC is REFUSED for the second principal (paired device) — the pairing surface is HOST-SIDE ONLY");
  assert.match(String(devIssue.error ?? ""), /lacks scope|device/i, "the refusal is explicit");
  const devRedeem = await rpc(PORT_SECOND, "channel.pairing.redeem", { pairingId: "never-issued" }, DEVICE_SECRET);
  assert.equal(devRedeem.ok, false, "the pairing redeem RPC is REFUSED for the second principal too (fail closed)");

  // ---- (b) the FIRST identity pairs through its ACTUAL authenticated
  // Telegram message (the transport-proven binding). ----
  const issueA = await rpc(PORT_SECOND, "channel.pairing.issue", { conversationId: CONV_A });
  assert.equal(issueA.ok, true, "the issue succeeds for the first identity");
  const issuedA = issueA.result as { pairingId?: string };
  transport.enqueue({ updateId: 70010, messageId: 80010, text: issuedA.pairingId as string, chat: { id: CONV_A, type: "private" }, externalSenderRef: CONV_A });
  const pollA = await adapter.pollOnce();
  assert.equal(pollA.processed, 1, "the first identity's code message is consumed");
  const bindingA = gw.ordis.channelBindings.requireVerified(keyA.canonical);
  assert.ok(bindingA && bindingA.state === "verified" && bindingA.principalId === PRINCIPAL, "the first identity's transport-proven binding is VERIFIED");

  // ---- (c) the SECOND EXTERNAL identity CANNOT bind the first
  // identity's conversation: the outstanding pairing for CONV_A is
  // sent from the SECOND identity's OWN conversation => the transport
  // does NOT confirm the intended namespace => REFUSED, NO binding. ----
  const issueA2 = await rpc(PORT_SECOND, "channel.pairing.issue", { conversationId: CONV_A });
  assert.equal(issueA2.ok, true, "a second issue for the same namespace succeeds (the first pairing is consumed)");
  const issuedA2 = issueA2.result as { pairingId?: string };
  transport.enqueue({ updateId: 70020, messageId: 80020, text: issuedA2.pairingId as string, chat: { id: CONV_B, type: "private" }, externalSenderRef: CONV_B });
  const pollC = await adapter.pollOnce();
  assert.equal(pollC.refused, 1, "the second external identity sending the first identity's code from its OWN conversation REFUSES (NO possession of the intended namespace)");
  assert.equal(pollC.processed, 0, "the mismatched attempt is NOT processed");
  const bindingAAfter = gw.ordis.channelBindings.requireVerified(keyA.canonical);
  assert.ok(bindingAAfter && bindingAAfter.state === "verified" && bindingAAfter.channelId === keyA.canonical, "the first identity's binding is UNCHANGED (no cross-binding)");
  assert.equal(adapter.resolveDestination(CONV_B), null, "the second identity's conversation is NOT registered by the mismatched attempt");

  // ---- (d) the second identity's OWN inbound pairing: its code
  // arrives through its OWN ACTUAL authenticated Telegram message =>
  // the VERIFIED binding materialises for ITS OWN transport-proven
  // identity. ----
  const issueB = await rpc(PORT_SECOND, "channel.pairing.issue", { conversationId: CONV_B });
  assert.equal(issueB.ok, true, "the issue succeeds for the second identity's namespace");
  const issuedB = issueB.result as { pairingId?: string };
  transport.enqueue({ updateId: 70030, messageId: 80030, text: issuedB.pairingId as string, chat: { id: CONV_B, type: "private" }, externalSenderRef: CONV_B });
  const pollB = await adapter.pollOnce();
  assert.equal(pollB.processed, 1, "the second identity's own code message is consumed");
  const bindingB = gw.ordis.channelBindings.requireVerified(keyB.canonical);
  assert.ok(bindingB && bindingB.state === "verified" && bindingB.principalId === PRINCIPAL, "the second identity's OWN transport-proven binding is VERIFIED");

  // ---- (e) ISOLATION: each conversation resolves ONLY to its OWN
  // transport-proven binding — the second identity's binding NEVER
  // cross-resolves to the first identity's conversation (and the
  // sender check of each binding only ever matches ITS OWN external
  // identity). ----
  const entryA = adapter.resolveDestination(CONV_A);
  const entryB = adapter.resolveDestination(CONV_B);
  assert.ok(entryA && entryA.channelId === keyA.canonical, "the first conversation resolves ONLY to the first transport-proven binding");
  assert.ok(entryB && entryB.channelId === keyB.canonical, "the second conversation resolves ONLY to the second transport-proven binding");
  assert.notEqual(bindingA.channelId, bindingB.channelId, "the two identities stay DISTINCT (no cross-resolution)");
});

// ============================================================================
// 5. THE DEFINITIVE COUNTEREXAMPLE (E-BC01-R): an authenticated principal
//    issues a pairing and tries to redeem it DIRECTLY via RPC, WITHOUT any
//    Telegram message => the binding is NOT created (fail closed +
//    audited). The INBOUND redemption is the UNIQUE operational mode.
// ============================================================================

test("E-BC01-R: an authenticated principal issues a pairing and tries to redeem it DIRECTLY via channel.pairing.redeem WITHOUT any Telegram message => the binding is NOT created (fail closed + audited)", async (t) => {
  const dir = tmpDir("rpc-direct");
  const transport = new ControlledTelegramTransport({ transportId: "e-bc01-rpc-direct-transport" });
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir);
  gw = await startGateway(dir, PORT_RPC_BYPASS, transport);
  const key = deriveBindingKey("telegram", INSTANCE, CONV_A);

  // ---- the authenticated principal issues the single-use challenge. ----
  const issueRes = await rpc(PORT_RPC_BYPASS, "channel.pairing.issue", { conversationId: CONV_A });
  assert.equal(issueRes.ok, true, "the issue RPC succeeds (the PRESERVED challenge path)");
  const issued = issueRes.result as { pairingId?: string };

  // ---- NO Telegram message was EVER delivered (the transport stays
  // idle — NO inbound redemption can have run). ----
  assert.equal(transport.sends().length, 0, "NO transport activity whatsoever");

  // ---- the DIRECT RPC redemption — WITHOUT any Telegram message. ----
  const redeemRes = await rpc(PORT_RPC_BYPASS, "channel.pairing.redeem", { pairingId: issued.pairingId as string });
  assert.equal(redeemRes.ok, false, "the DIRECT RPC redemption REFUSES (NO external transport proof — fail closed)");
  assert.match(String(redeemRes.error ?? ""), /no external transport proof|INBOUND redemption/i, "the refusal is explicit");

  // ---- THE BINDING IS NOT CREATED: the Gateway's OWN binding store has
  // NO binding for the conversation; the runtime registry has NO
  // registration. ----
  assert.equal(gw.ordis.channelBindings.requireVerified(key.canonical), null, "the binding store has NO binding for the conversation");
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed");
  assert.equal(adapter.resolveDestination(CONV_A), null, "the runtime registry has NO registration");
  assert.equal(transport.sends().length, 0, "NO governed turn (the refusal NEVER produces a reply send)");

  // ---- the refusal is AUDITED. ----
  const audited = gw.audit.tail({ q: "channel.pairing.redeem_refused", limit: 20 });
  assert.ok(
    audited.some((ev) => ev.event === "channel.pairing.redeem_refused" && JSON.stringify(ev.meta ?? {}).includes("no external transport proof")),
    "the refusal is audited (the reason names the missing external transport proof)",
  );

  // ---- the refusal does NOT consume the pairing: the INBOUND
  // redemption (the UNIQUE operational mode) still materialises the
  // transport-proven binding afterwards. ----
  transport.enqueue({ updateId: 70050, messageId: 80050, text: issued.pairingId as string, chat: { id: CONV_A, type: "private" }, externalSenderRef: CONV_A });
  const poll = await adapter.pollOnce();
  assert.equal(poll.processed, 1, "the INBOUND redemption still consumes the challenge");
  const binding = gw.ordis.channelBindings.requireVerified(key.canonical);
  assert.ok(binding && binding.state === "verified" && binding.principalId === PRINCIPAL, "the transport-proven binding materialises through the INBOUND path ONLY");
});