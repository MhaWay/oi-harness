// SPEC-E001 Tranche E — E001_WHATSAPP_FINAL_CLOSURE: the FINAL-CLOSURE
// COUNTEREXAMPLES (WA-CE-R01..R07). Each counterexample is DISCRIMINATING:
// it FAILS against the pre-closure behaviour and PASSES against the closure:
//   R01  an official webhook message carrying messages[].group_id => the
//        OFFICIAL Groups API discriminator is RECOGNIZED: the message is
//        classified "group" and REFUSED BEFORE any authority mutation (no
//        binding, no governed turn, no window update; a pairing code inside
//        a group message is NOT consumed); the GET verification handshake
//        VERIFIES hub.mode=subscribe (an absent/wrong mode NEVER echoes);
//   R02  a TELEGRAM redemption attempt of a WHATSAPP-namespaced pairing with
//        the SAME external ID => REFUSED and NOT consumed (the namespace
//        property is SYMMETRIC: the externalId comparison ALONE is NOT a
//        complete namespace check); the telegram-namespaced positive control
//        IS redeemed;
//   R03  the authorized template SURVIVES post-reservation mutation of the
//        caller's object AND of every returned reference (the claim carries
//        an INDEPENDENT + IMMUTABLE snapshot; the send mode is DERIVED from
//        the authorized payload; the durable file is unchanged);
//   R04  a FAILED reservation leaves NO usable claim (the in-memory
//        insertion is ROLLED BACK; the gate has NOTHING to consume; ZERO
//        transport calls);
//   R05  an authorized MEDIA surface dispatches MEDIA even when the caller
//        OMITS the mediaRef (NO implicit downgrade to a text send);
//   R06  the REAL-Gateway whatsapp-only witness: the D-001 lifecycle
//        selects the destination's AUTHORITATIVE ledger BEFORE the
//        reservation, binds the host-authorized template THERE and settles
//        the SAME claim (ONE durable dispatch claim for the external
//        effect; the SHARED ledger carries NO claim for the whatsapp
//        destination);
//   R07  a FAILED durable settlement (the ledger store path is a DIRECTORY
//        at settlement time): the claim SURVIVES (the in-memory rollback
//        keeps the exclusivity), quiescence is BLOCKED (ownership HELD), a
//        SECOND notification REFUSES with ZERO resend, and the explicit
//        resolution after the restore is DURABLE.
//
// LOUD DISCLOSURE: every transport assertion below runs against the
// CONTROLLED TRANSPORT DOUBLE — it is NOT real-platform validation. No real
// credentials exist in this environment; the external prerequisites (Meta
// Business account, Cloud API credentials, dedicated number) are DECLARED,
// never simulated (synthetic_success_evidence: FORBIDDEN;
// real_platform_validation stays NOT_PERFORMED; production_cutover:
// BLOCKED).
//
// Node --test; repo conventions (node:test + assert/strict + tmpdir
// cleanup). NO conditional skips. Node --experimental-strip-types: NO
// enums, NO namespaces, NO constructor parameter properties.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { ChannelIdentityBindingStore } from "../src/ordis-channels.ts";
import { deriveBindingKey, PairingStore } from "../src/ordis-pairing.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";
import { createChannelIngressSeam } from "../src/ordis-channel-ingress.ts";
import { PresenceEventLog } from "@o-harness/core";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import {
  WhatsAppChannelAdapter,
  WHATSAPP_DECLARED_CAPABILITIES,
} from "../src/plugins/whatsapp/index.ts";
import {
  ControlledWhatsAppTransport,
  parseWhatsAppWebhookPayload,
} from "../src/plugins/whatsapp/whatsapp-transport.ts";
import type { WhatsAppAdapterOptions } from "../src/plugins/whatsapp/index.ts";
import type { WhatsAppTransport, WhatsAppSendAcceptance, WhatsAppTemplateMessage } from "../src/plugins/whatsapp/whatsapp-transport.ts";
import { OutboundCorrelationLedger, OrdisOutboundStoreError } from "../src/ordis-outbound.ts";
import { TelegramChannelAdapter } from "../src/plugins/telegram/index.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";
import type { TelegramAdapterOptions } from "../src/plugins/telegram/index.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/** Bounded wait (the file MUST NOT hang). */
async function boundedWait<T>(fn: () => T | null, pred: (v: T) => boolean, timeoutMs: number, label: string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v !== null && v !== undefined && pred(v)) return v;
    if (Date.now() - t0 >= timeoutMs) throw new Error("boundedWait timeout (" + timeoutMs + "ms): " + label);
    await sleep(25);
  }
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function rawRequest(method: string, port: number, path: string, chunks: Buffer[], headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const headerLines = Object.entries(headers).map(([k, v]) => k + ": " + v + "\r\n").join("");
    const sock = net.connect(port, "127.0.0.1", () => {
      sock.write(method + " " + path + " HTTP/1.1\r\nhost: 127.0.0.1:" + port + "\r\n" + (method === "POST" ? "content-type: application/json\r\ncontent-length: " + total + "\r\n" : "") + headerLines + "connection: close\r\n\r\n");
      let i = 0;
      const writeNext = () => {
        if (i >= chunks.length) return;
        const c = chunks[i++];
        sock.write(c);
        setTimeout(writeNext, 25);
      };
      writeNext();
    });
    let data = "";
    let settled = false;
    sock.setEncoding("utf8");
    sock.on("data", (d) => { data += d; });
    sock.on("end", () => {
      if (settled) return;
      settled = true;
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(data);
      const idx = data.indexOf("\r\n\r\n");
      resolve({ status: m ? Number(m[1]) : 0, body: idx >= 0 ? data.slice(idx + 4) : "" });
    });
    sock.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(new Error("raw request timeout"));
    }, 20_000);
    timer.unref?.();
  });
}

// ============================================================================
// Constants (fabricated — NOT real credentials)
// ============================================================================

const TOKEN = "TEST-WA-CREDENTIAL-rc"; // fabricated, NOT a real credential
const TG_TOKEN = "TEST-TG-CREDENTIAL-rc"; // fabricated, NOT a real credential
const WA_APP_SECRET = "rc-app-secret-fabricated"; // fabricated (the webhook HMAC key)
const WA_VERIFY_TOKEN = "rc-verify-token-fabricated"; // fabricated (the GET handshake)
const WA_INSTANCE = "whatsapp-instance-rc";
const TG_INSTANCE = "telegram-instance-rc";
// In a verified PRIVATE conversation the conversation id IS the sender
// wa_id (the official 1:1 business-chat shape).
const OWNER_WA = "39-wa-owner-rc";
// The controlled transport double's credential-probe identity.
const CONTROLLED_PN = "controlled-phone-number-id";
const PRINCIPAL = "admin";
const WA_TASK_TEXT = "please delegate the journal digest work (rc final closure)";
const DELEGATE_TASK = "digest the ingestion journal and report (rc delegated task)";
const WA_DELEGATION_REPLY = "rc: the delegation is running (the ACTUAL model reply after the runtime delegation)";
const MINION_ANSWER = "rc minion completed the delegated task";
const TEMPLATE_NAME = "mission_outcome_notice";
const WA_DEST = "whatsapp:" + WA_INSTANCE + ":" + OWNER_WA;

// ============================================================================
// The component fixture (the authority-closure pattern: the REAL adapter +
// the REAL binding store + the REAL event log + the REAL governed ingress).
// ============================================================================

interface Fixture {
  dir: string;
  adapter: WhatsAppChannelAdapter;
  transport: ControlledWhatsAppTransport;
  bindingStore: ChannelIdentityBindingStore;
  eventLog: PresenceEventLog;
  pairStore: PairingStore;
  audits: Array<{ event: string; detail: Record<string, unknown> }>;
  counters: { turnCount: number };
  adapterDir: string;
}

function fixture(over: Partial<WhatsAppAdapterOptions> = {}): Fixture {
  const dir = freshDir("oh-wa-rc-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const key = deriveBindingKey("whatsapp", WA_INSTANCE, OWNER_WA);
  bindingStore.create({ channelId: key.canonical, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(key.canonical, { principalId: "principal-rc", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledWhatsAppTransport();
  const audits: Array<{ event: string; detail: Record<string, unknown> }> = [];
  const counters = { turnCount: 0 };
  const adapterDir = join(dir, "adapter");
  const pairStore = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore });
  const adapter = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: adapterDir,
    accessToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: WA_INSTANCE,
    capabilitiesAllowlist: [...WHATSAPP_DECLARED_CAPABILITIES],
    audit: (event, detail) => audits.push({ event, detail: detail as Record<string, unknown> }),
    channelPairingStore: pairStore,
    ...over,
  });
  adapter.registerConversation({ conversationId: OWNER_WA, channelId: key.canonical, kind: "private" });
  const lifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    governedTurn: () => { counters.turnCount += 1; },
  });
  const seam = createChannelIngressSeam({
    enabled: true,
    adapter: adapter.identity,
    lifecycle: {
      ingest: (input, o) => lifecycle.ingest(input, o as never) as never,
      reserveProcessing: (eid, pid) => lifecycle.reserveProcessing(eid, pid) as never,
      runGovernedTurn: (eid, b) => lifecycle.runGovernedTurn(eid, b as never),
      markResponsePersisted: (eid) => lifecycle.markResponsePersisted(eid),
      responseContentFor: (eid) => lifecycle.responseContentFor(eid),
      markIndeterminate: (eid, detail) => lifecycle.markIndeterminate(eid, detail),
      observeDelivery: (eid, d) => lifecycle.observeDelivery(eid, d),
    },
    bindings: {
      resolveBinding: (k) => bindingStore.get(k.canonical),
      bindingIsDurable: (b) => bindingStore.get(b.channelId) !== null,
    },
    outbound: {
      deliver: async ({ eventId }) => ({
        schemaVersion: "channel-reply-evidence-v1" as const,
        kind: "conversational_reply" as const,
        deliveryId: "channel-reply-" + eventId,
        correlationId: eventId,
        destinationRef: "whatsapp:" + WA_INSTANCE + ":" + OWNER_WA,
        observed: "in_flight" as const,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    },
  });
  adapter.attachIngress(seam);
  return { dir, adapter, transport, bindingStore, eventLog, audits, counters, adapterDir, pairStore };
}

/** The OFFICIAL Cloud API webhook grammar payload (NO conversation-type
 *  field); the OPTIONAL official Groups API discriminator group_id rides
 *  messages[].group_id (R01). */
function officialPayload(
  specs: Array<{ wamid: string; from?: string; text?: string; groupId?: string }>,
  opts: { phoneNumberId?: string; omitPhoneNumberId?: boolean } = {},
) {
  const metadata: Record<string, unknown> = { display_phone_number: "15550009999" };
  if (!opts.omitPhoneNumberId) metadata.phone_number_id = opts.phoneNumberId ?? "pn-rc";
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "wba-rc",
      changes: [{
        value: {
          messaging_product: "whatsapp",
          metadata,
          contacts: [],
          messages: specs.map((s) => ({
            from: s.from ?? OWNER_WA,
            id: s.wamid,
            timestamp: String(Math.floor(Date.now() / 1000)),
            type: "text",
            text: { body: s.text ?? "hello from the owner" },
            ...(s.groupId !== undefined ? { group_id: s.groupId } : {}),
          })),
        },
        field: "messages",
      }],
    }],
  };
}// ============================================================================
// The telegram component fixture (R02 — the SYMMETRIC namespace property:
// the REAL telegram adapter + the REAL PairingStore + the REAL binding
// store; the governed seam is NOT needed — the pairing redemption path is
// the unit under test and the code message NEVER enters the seam).
// ============================================================================

interface TelegramFixture {
  dir: string;
  adapter: TelegramChannelAdapter;
  transport: ControlledTelegramTransport;
  bindingStore: ChannelIdentityBindingStore;
  pairStore: PairingStore;
  audits: Array<{ event: string; detail: Record<string, unknown> }>;
}

function tgFixture(): TelegramFixture {
  const dir = freshDir("oh-wa-rc-tg-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledTelegramTransport();
  const audits: Array<{ event: string; detail: Record<string, unknown> }> = [];
  const pairStore = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore });
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    botToken: TG_TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: TG_INSTANCE,
    capabilitiesAllowlist: ["receive.inbound", "send.outbound", "health.observe", "recovery.report"],
    audit: (event, detail) => audits.push({ event, detail: detail as Record<string, unknown> }),
    channelPairingStore: pairStore,
  });
  adapter.start();
  return { dir, adapter, transport, bindingStore, pairStore, audits };
}

// ============================================================================
// The REAL-Gateway helpers (R06/R07 — the whatsapp-only composition: NO
// telegram config => the SHARED channel dispatch ledger is NOT composed;
// the destination's AUTHORITATIVE ledger is the whatsapp vertical ledger).
// ============================================================================

const WA_TOKEN_RC = "TEST-WA-CREDENTIAL-rc-gw"; // fabricated, NOT a real credential
const RC_MODEL_ID = "rcmodel";

/** The LLM PROVIDER HTTP transport double (the SAME pattern the frozen
 *  witness uses): scripted main-session answers (the REAL ords_delegate
 *  tool_call) + the gated MINION branch (the delegated mission stays
 *  IN-FLIGHT until the subscription is registered). */
function controlledDelegationProviderHttp(opts: {
  script: Array<{ content?: string; tool_calls?: Array<{ name: string; args: Record<string, unknown> }> }>;
  gateMinion?: Promise<void>;
  minionAnswer: string;
}): Promise<{ url: string; close: () => void; requests: Array<{ body: string; stream: boolean; isMinion: boolean }> }> {
  const script = [...opts.script];
  const requests: Array<{ body: string; stream: boolean; isMinion: boolean }> = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", async () => {
        const method = req.method ?? "GET";
        const urlPath = (req.url ?? "/").replace(/\?.*$/, "");
        if (method === "GET" && /\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: RC_MODEL_ID, max_model_len: 32768 }] }));
          return;
        }
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        const isMinion = body.includes("[governed mission ");
        const stream = /"stream"\s*:\s*true/.test(body);
        requests.push({ body, stream, isMinion });
        if (isMinion && opts.gateMinion) await opts.gateMinion;
        const resp = isMinion
          ? { content: opts.minionAnswer }
          : (script.length > 0 ? script.shift()! : { content: "controlled-answer" });
        const message: Record<string, unknown> = { role: "assistant", content: resp.content ?? "" };
        const toolCalls = resp.tool_calls ?? [];
        try {
          if (!stream) {
            if (toolCalls.length > 0) {
              message.tool_calls = toolCalls.map((tc, i) => ({
                id: "call_" + i, type: "function",
                function: { name: tc.name, arguments: JSON.stringify(tc.args) },
              }));
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
            return;
          }
          res.writeHead(200, { "content-type": "text/event-stream" });
          const send = (o: string) => { res.write("data: " + o + "\n\n"); };
          if (toolCalls.length > 0) {
            send(JSON.stringify({
              choices: [{
                delta: {
                  tool_calls: toolCalls.map((tc, i) => ({
                    index: i,
                    id: "call_" + i,
                    type: "function",
                    function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                  })),
                },
              }],
            }));
          } else {
            send(JSON.stringify({ choices: [{ delta: { content: resp.content ?? "" } }] }));
          }
          send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
          res.write("data: [DONE]\n\n");
          res.end();
        } catch { /* the client may be gone — never throw in the responder */ }
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } }, requests });
    });
  });
}

/** Seed the persisted gateway files (the existing-witness pattern). */
function seedGatewayFiles(dir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "rcprov",
      name: "rcprov",
      baseUrl: providerUrl,
      models: [{ id: RC_MODEL_ID, reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "rcprov", modelId: RC_MODEL_ID, effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** The REAL Gateway — WHATSAPP-ONLY composition (NO telegram config): the
 *  explicit development-only opt-in + the authorized transport injection
 *  seam. The SHARED channel dispatch ledger (the telegram plane) is NOT
 *  composed — R06/R07 exercise the destination's AUTHORITATIVE ledger. */
async function startGatewayWaOnly(dir: string, port: number, waTransport: WhatsAppTransport): Promise<Gateway> {
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "witness-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: PRINCIPAL,
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 8 },
    // DISCLOSED transport-level double (the DESIGNED deterministic
    // accounting injection; the units under test are NEVER mocked).
    accountingAdapter: createDeterministicAccountingAdapter("exact", "rc-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    whatsapp: {
      developmentOnly: true,
      accessToken: WA_TOKEN_RC,
      // DISCLOSED transport-level double (the REQUIRED explicit injection).
      transport: waTransport,
      appSecret: WA_APP_SECRET,
      webhookVerifyToken: WA_VERIFY_TOKEN,
      adapterInstanceId: WA_INSTANCE,
      capabilitiesAllowlist: ["receive.inbound", "send.outbound"],
    },
  }, dir);
  gw.registry.register({
    id: "local",
    name: "rc-local",
    kind: "local",
    trusted: true,
    scopes: ["read", "write", "admin"],
    localHandler: () => ({ ok: true, output: "controlled-local-effect" }),
  });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  return gw;
}

/** The authenticated HTTP RPC helper (the REAL authenticated surface). */
async function rpc(port: number, method: string, params: Record<string, unknown> = {}): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close", authorization: "Bearer witness-token" };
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

/** The OFFICIAL Cloud API webhook payload (the REAL grammar; the business
 *  number is metadata.phone_number_id, the sender messages[].from). */
function officialWaWebhook(wamid: string, text: string): Record<string, unknown> {
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "wba-rc-gw",
      changes: [{
        value: {
          messaging_product: "whatsapp",
          metadata: {
            display_phone_number: "15550100100",
            phone_number_id: CONTROLLED_PN,
          },
          contacts: [],
          messages: [{
            from: OWNER_WA,
            id: wamid,
            timestamp: String(Math.floor(Date.now() / 1000)),
            type: "text",
            text: { body: text },
          }],
        },
        field: "messages",
      }],
    }],
  };
}

/** The SIGNED webhook POST through the REAL Gateway HTTP surface. */
async function postSignedWaWebhook(port: number, payload: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const raw = Buffer.from(JSON.stringify(payload), "utf8");
  const signature = "sha256=" + createHmac("sha256", WA_APP_SECRET).update(raw).digest("hex");
  const res = await fetch("http://127.0.0.1:" + port + "/channels/whatsapp/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": signature, connection: "close" },
    body: raw,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

// ============================================================================
// R07 (disclosed): the injection transport double — it rides the SAME
// controlled transport and injects ONE failure at the FIRST template send:
// the ledger store file is REMOVED and a DIRECTORY is placed AT its path =>
// the subsequent durable settlement rename FAILS (the atomicWrite target
// cannot be a directory). Everything else delegates BIT-IDENTICALLY.
// ============================================================================

class InjectingControlledTransport implements WhatsAppTransport {
  readonly platform = "whatsapp";
  readonly transportId = "rc-injecting-transport";
  #inner: ControlledWhatsAppTransport;
  #ledgerFile: string;
  #injected = false;
  injections = 0;
  constructor(inner: ControlledWhatsAppTransport, ledgerFile: string) {
    this.#inner = inner;
    this.#ledgerFile = ledgerFile;
  }
  async getPhoneNumberProfile(): Promise<{ phoneNumberId: string; displayName: string; verifiedName?: string }> {
    return this.#inner.getPhoneNumberProfile();
  }
  async sendMessage(input: { destination: string; text: string; template?: WhatsAppTemplateMessage }): Promise<WhatsAppSendAcceptance> {
    if (input.template !== undefined && !this.#injected) {
      this.#injected = true;
      this.injections += 1;
      // The ledger store path becomes a DIRECTORY: the next durable
      // settlement (the atomic rename onto it) FAILS => the claim survives
      // with its exclusivity (the in-memory rollback).
      rmSync(this.#ledgerFile, { force: true });
      mkdirSync(this.#ledgerFile);
    }
    return this.#inner.sendMessage(input);
  }
  async sendMedia(input: { destination: string; mediaRef: string; caption?: string }): Promise<WhatsAppSendAcceptance> {
    return this.#inner.sendMedia(input);
  }
}// ============================================================================
// WA-CE-R01 — OFFICIAL_GROUP_ISOLATION
// ============================================================================

test("WA-CE-R01: the official messages[].group_id discriminator is RECOGNIZED — a group message is REFUSED BEFORE any authority mutation + the GET handshake VERIFIES hub.mode=subscribe", async () => {
  // (1) the PARSER: group_id WINS the classification (pre-fix: from + type +
  //     phone_number_id alone classified the message PRIVATE).
  const groupPayload = officialPayload([{ wamid: "wamid-rc-r01-parse", text: "group message", groupId: "group-rc-1" }]);
  const parsed = parseWhatsAppWebhookPayload(groupPayload);
  assert.equal(parsed.length, 1, "the group message parses");
  assert.equal(parsed[0].conversation.type, "group", "the official group_id discriminator WINS the classification (NEVER defaulted to private)");
  assert.equal(parsed[0].groupId, "group-rc-1", "the group discriminator is CARRIED on the parsed message");
  // the CONTROL: WITHOUT group_id the official 1:1 path stays private.
  const parsedPrivate = parseWhatsAppWebhookPayload(officialPayload([{ wamid: "wamid-rc-r01-private" }]));
  assert.equal(parsedPrivate[0].conversation.type, "personal", "the 1:1 control path is UNCHANGED");
  assert.equal(parsedPrivate[0].groupId, undefined, "the 1:1 message carries NO group discriminator");

  // (2) the ADAPTER: a signed-shape group webhook is REFUSED BEFORE ANY
  //     AUTHORITY MUTATION — NO event, NO governed turn, NO window, and a
  //     pairing code INSIDE the group message is NOT consumed.
  const f = fixture();
  f.adapter.start();
  // A SEPARATE conversation for the pairing code (the fixture's OWN
  // verified binding is for OWNER_WA — a DIFFERENT key; the assertion
  // below proves the group message materialises NO binding).
  const PAIR_WA = "39-wa-pair-rc";
  const keyPair = deriveBindingKey("whatsapp", WA_INSTANCE, PAIR_WA);
  const p = f.pairStore.issue({ key: keyPair, boundPrincipalId: "principal-rc", channelKind: "private", ttlMs: 60_000 });
  const res = await f.adapter.handleWebhook(officialPayload([{ wamid: "wamid-rc-r01-1", from: PAIR_WA, text: p.pairingId, groupId: "group-rc-1" }]));
  assert.equal(res.refused, 1, "the group message is REFUSED (no operational group support)");
  assert.equal(res.processed, 0, "the group message NEVER traverses the governed path");
  assert.equal(res.acknowledged, true, "deterministic refusal — acked (poison-message defence)");
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 0, "NO event persisted (NO authority mutation)");
  assert.equal(f.counters.turnCount, 0, "NO governed turn ran");
  assert.equal(f.pairStore.get(p.pairingId)?.consumedAt, undefined, "the pairing code inside the group message is NOT consumed (the refusal runs BEFORE the redemption)");
  assert.equal(f.bindingStore.get(keyPair.canonical), null, "NO binding materialises");
  // NO temporal authority: the window is NOT opened => the free-form send
  // refuses (the group webhook confers NO outbound authority).
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "x", inboundEventId: "evt-rc-r01" }),
    /CUSTOMER SERVICE WINDOW is CLOSED/,
    "the group webhook confers NO window authority",
  );

  // (3) the REAL-Gateway GET handshake: the official subscribe mode is
  //     VERIFIED — an absent/wrong hub.mode NEVER echoes (fail closed).
  const dir = freshDir("oh-wa-rc-r01-gw-");
  const port = await freePort();
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    presenceGoverned: true,
    ordisGoverned: true,
    whatsapp: {
      developmentOnly: true,
      accessToken: TOKEN,
      transport: new ControlledWhatsAppTransport(),
      appSecret: WA_APP_SECRET,
      webhookVerifyToken: WA_VERIFY_TOKEN,
      adapterInstanceId: WA_INSTANCE,
      capabilitiesAllowlist: [...WHATSAPP_DECLARED_CAPABILITIES],
    },
  }, dir);
  await gw.start();
  try {
    const path = "/channels/whatsapp/webhook";
    const noMode = await rawRequest("GET", port, path + "?hub.verify_token=" + WA_VERIFY_TOKEN + "&hub.challenge=RC-CHALLENGE", [], {});
    assert.equal(noMode.status, 403, "an ABSENT hub.mode NEVER echoes (fail closed)");
    const wrongMode = await rawRequest("GET", port, path + "?hub.mode=unsubscribe&hub.verify_token=" + WA_VERIFY_TOKEN + "&hub.challenge=RC-CHALLENGE", [], {});
    assert.equal(wrongMode.status, 403, "a WRONG hub.mode NEVER echoes (fail closed)");
    const ok = await rawRequest("GET", port, path + "?hub.mode=subscribe&hub.verify_token=" + WA_VERIFY_TOKEN + "&hub.challenge=RC-CHALLENGE", [], {});
    assert.equal(ok.status, 200, "the official subscribe mode + the matching token echo the challenge");
    assert.equal(ok.body, "RC-CHALLENGE", "hub.challenge is echoed EXACTLY");
    const wrongToken = await rawRequest("GET", port, path + "?hub.mode=subscribe&hub.verify_token=WRONG&hub.challenge=RC-CHALLENGE", [], {});
    assert.equal(wrongToken.status, 403, "the verify-token match stays REQUIRED (unchanged)");
  } finally {
    await gw.stop();
  }
});

// ============================================================================
// WA-CE-R02 — BIDIRECTIONAL_NAMESPACE_ISOLATION (the SYMMETRIC property)
// ============================================================================

test("WA-CE-R02: a TELEGRAM redemption of a WHATSAPP-namespaced pairing with the SAME external ID is REFUSED and NOT consumed (the namespace property is SYMMETRIC)", async () => {
  const f = tgFixture();
  const RC_CONV = "chat-rc-r02";
  // (1) the NEGATIVE: a WHATSAPP-platform pairing whose externalId EQUALS
  //     the telegram transport conversation. Possessing the external
  //     identity on WhatsApp is NOT proof of the same identity on Telegram
  //     — the externalId comparison ALONE is an INCOMPLETE namespace check.
  const keyWa = deriveBindingKey("whatsapp", WA_INSTANCE, RC_CONV);
  const pWa = f.pairStore.issue({ key: keyWa, boundPrincipalId: "principal-rc", channelKind: "private", ttlMs: 60_000 });
  f.transport.enqueue({ updateId: 9001, messageId: 9101, text: pWa.pairingId, chat: { id: RC_CONV, type: "private" }, externalSenderRef: RC_CONV });
  const resWa = await f.adapter.pollOnce();
  assert.ok(resWa.refused >= 1, "the cross-platform redemption is REFUSED (the namespaced key is verified BEFORE the consumption)");
  assert.equal(f.pairStore.get(pWa.pairingId)?.consumedAt, undefined, "the foreign-namespaced pairing is NOT consumed");
  assert.equal(f.bindingStore.get(keyWa.canonical), null, "NO WhatsApp binding materialises through the telegram boundary");
  assert.ok(f.audits.some((a) => a.event === "telegram.inbound.refused"), "the refusal is AUDITED");
  // (2) the POSITIVE control: the TELEGRAM-namespaced pairing of THIS
  //     adapter instance with the transport-confirmed external id IS
  //     redeemed (the existing single-use primitive — UNCHANGED).
  const keyTg = deriveBindingKey("telegram", TG_INSTANCE, RC_CONV);
  const pTg = f.pairStore.issue({ key: keyTg, boundPrincipalId: "principal-rc", channelKind: "private", ttlMs: 60_000 });
  // the offset discipline: the FIRST message (9001) was ACKed => the
  // EXCLUSIVE offset advanced to 9002 => the SECOND message rides 9003
  // (updateId > offset — the official getUpdates semantics).
  f.transport.enqueue({ updateId: 9003, messageId: 9103, text: pTg.pairingId, chat: { id: RC_CONV, type: "private" }, externalSenderRef: RC_CONV });
  const resTg = await f.adapter.pollOnce();
  assert.equal(resTg.processed, 1, "the matching-namespaced telegram pairing IS redeemed");
  assert.notEqual(f.pairStore.get(pTg.pairingId)?.consumedAt, undefined, "the matching pairing IS consumed");
  const bindingTg = f.bindingStore.get(keyTg.canonical);
  assert.ok(bindingTg && bindingTg.state === "verified", "the redemption materialises the VERIFIED binding");
  assert.equal(bindingTg?.principalId, "principal-rc", "the binding is bound to the pairing's principal");
});

// ============================================================================
// WA-CE-R03 — IMMUTABLE_DURABLE_PAYLOAD
// ============================================================================

test("WA-CE-R03: the authorized template SURVIVES post-reservation mutation of the caller's object AND of every returned reference (the claim is an INDEPENDENT + IMMUTABLE snapshot)", async () => {
  const f = fixture();
  f.adapter.start();
  await f.adapter.handleWebhook(officialPayload([{ wamid: "wamid-rc-r03-win" }]));
  const T_ORIGINAL = {
    name: "mission_outcome_notice",
    language: { code: "en_US" },
    components: [{ type: "body", parameters: [{ type: "text", text: "authorized parameter" }] }],
  };
  const T = JSON.parse(JSON.stringify(T_ORIGINAL));
  const rec = f.adapter.outboundLedger.reserve({
    kind: "mission_notification",
    authorizedDestination: "whatsapp:" + WA_INSTANCE + ":" + OWNER_WA,
    content: "r03 content",
    subscriptionId: "sub-rc",
    missionId: "mission-rc",
    authoritativeEventId: "evt-rc-r03",
    authorizedTemplate: T,
  });
  // (1) the MUTATION of the caller's ORIGINAL object NEVER travelled into
  //     the claim: the record returned by reserve() carries an
  //     INDEPENDENT + IMMUTABLE snapshot (pre-fix: reserve() stored the
  //     caller's object BY REFERENCE — the mutation WAS the claim).
  T.components[0].parameters[0].text = "MUTATED-ORIGINAL";
  assert.equal(rec.detail.authorizedTemplate.components[0].parameters[0].text, "authorized parameter", "the reserve() reference is INDEPENDENT of the caller's object");
  // (2) the returned references are INDEPENDENT of the INTERNAL record:
  //     mutating them NEVER reaches the claim (the durable file check
  //     below proves it).
  rec.detail.authorizedTemplate.components[0].parameters[0].text = "MUTATED-RETURNED";
  const got = f.adapter.outboundLedger.get(rec.deliveryId);
  assert.ok(got, "the record is readable");
  assert.equal(got.detail.authorizedTemplate.components[0].parameters[0].text, "authorized parameter", "the get() reference reflects the INTERNAL (unmutated) claim");
  got.detail.authorizedTemplate.components[0].parameters[0].text = "MUTATED-GET-COPY";
  // (3) the DURABLE file carries the AUTHORIZED snapshot (unchanged).
  const raw = JSON.parse(readFileSync(f.adapter.outboundLedger.storeFile, "utf8")) as { records: Array<Record<string, unknown>> };
  const stored = raw.records.find((r) => r.deliveryId === rec.deliveryId);
  assert.ok(stored, "the durable record exists");
  const storedTemplate = stored.detail.authorizedTemplate as { components: Array<{ parameters: Array<{ text: string }> }> };
  assert.equal(storedTemplate.components[0].parameters[0].text, "authorized parameter", "the durable claim is the AUTHORIZED snapshot");
  // (4) the MUTATED presented template => CONSERVATIVE REFUSAL (the claim
  //     is the immutable snapshot; the mutated object NEVER matches it).
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "r03 content", deliveryId: rec.deliveryId, template: T }),
    /does NOT match the ledger-AUTHORIZED template/,
  );
  assert.equal(f.transport.sends().length, 0, "ZERO transport calls for the mutated template");
  // (5) the UNALTERED authorized template (a fresh copy) rides.
  const T2 = JSON.parse(JSON.stringify(T_ORIGINAL));
  const out = await f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "r03 content", deliveryId: rec.deliveryId, template: T2 });
  assert.equal(out.accepted, true, "the UNALTERED authorized template is dispatched");
  const sends = f.transport.sends();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].template?.components?.[0]?.parameters?.[0]?.text, "authorized parameter", "the transport receives the AUTHORIZED template (NOT any mutated surface)");
});

// ============================================================================
// WA-CE-R04 — a FAILED reservation leaves NO usable claim
// ============================================================================

test("WA-CE-R04: a FAILED reservation leaves NO usable claim (the insertion is ROLLED BACK; the gate has NOTHING to consume; ZERO transport calls)", async () => {
  const f = fixture();
  f.adapter.start();
  await f.adapter.handleWebhook(officialPayload([{ wamid: "wamid-rc-r04-win" }]));
  const ledger = f.adapter.outboundLedger;
  // simulate the persistence failure: the ledger's state dir is gone (the
  // atomicWrite target cannot be written).
  rmSync(join(f.adapterDir, "outbound"), { recursive: true, force: true });
  let deliveryId = "";
  assert.throws(
    () => ledger.reserve({
      kind: "conversational_reply",
      authorizedDestination: "whatsapp:" + WA_INSTANCE + ":" + OWNER_WA,
      content: "r04 content",
      inboundEventId: "evt-rc-r04",
    }),
    (err: unknown) => {
      assert.ok(err instanceof OrdisOutboundStoreError, "the failed reservation PROPAGATES the store error");
      const msg = String((err as Error)?.message ?? err);
      assert.ok(/rolled back|NOT durably reserved/.test(msg), "the error DISCLOSES the rollback: " + msg);
      const m = /delivery (od-[a-z0-9]+)/.exec(msg);
      deliveryId = m ? m[1] : "";
      return true;
    },
  );
  assert.ok(deliveryId, "the delivery identity is derivable from the failure");
  // (1) NO usable claim: the in-memory insertion is ROLLED BACK (pre-fix:
  //     the map insertion ran BEFORE the persistence and the record stayed
  //     in the map — a claim that was NEVER durably persisted).
  assert.equal(ledger.get(deliveryId), null, "the failed reservation leaves NO record");
  assert.equal(ledger.list().length, 0, "the ledger carries NO record");
  // (2) the gate has NOTHING to consume => REFUSAL + ZERO transport calls.
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "r04 content", deliveryId }),
    /claim|delivery/,
  );
  assert.equal(f.transport.sends().length, 0, "ZERO transport calls for the rolled-back claim");
});

// ============================================================================
// WA-CE-R05 — the send mode is DERIVED from the AUTHORIZED payload
// ============================================================================

test("WA-CE-R05: an authorized MEDIA surface dispatches MEDIA even when the caller OMITS the mediaRef (NO implicit downgrade to a text send)", async () => {
  const f = fixture();
  f.adapter.start();
  await f.adapter.handleWebhook(officialPayload([{ wamid: "wamid-rc-r05-win" }]));
  const rec = f.adapter.outboundLedger.reserve({
    kind: "conversational_reply",
    authorizedDestination: "whatsapp:" + WA_INSTANCE + ":" + OWNER_WA,
    content: "r05 caption",
    inboundEventId: "evt-rc-r05",
    authorizedMediaRef: "media-rc-05",
  });
  // The caller OMITS the mediaRef (pre-fix: the send mode was derived from
  // the OPTIONAL presence of the caller's fields => the authorized media
  // surface was DOWNGRADED to a text send).
  const out = await f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "r05 caption", deliveryId: rec.deliveryId });
  assert.equal(out.accepted, true, "the authorized media dispatch is ACCEPTED");
  const sends = f.transport.sends();
  assert.equal(sends.length, 1, "EXACTLY ONE transport call");
  assert.equal(sends[0].media, true, "the send mode is DERIVED from the AUTHORIZED payload — MEDIA, NOT text");
  assert.equal(sends[0].text, "r05 caption", "the caption is the authorized content");
  // the durable claim carried the media surface (the authority).
  const got = f.adapter.outboundLedger.get(rec.deliveryId);
  assert.equal((got?.detail as Record<string, unknown>).authorizedMediaRef, "media-rc-05", "the claim BINDS the authorized media surface");
});// ============================================================================
// The shared REAL-Gateway runtime setup (R06/R07): the WHATSAPP-ONLY
// composition — boot (the identity bootstrap) + the operational runtime +
// the OPERATIONAL pairing flow + the RUNTIME-produced mission (the
// provider double emits the REAL ords_delegate tool_call; the test NEVER
// mints it) + the lifecycle-generated conversational reply.
// ============================================================================

interface WaOnlyRuntime {
  dir: string;
  port: number;
  provider: { url: string; close: () => void; requests: Array<{ body: string; stream: boolean; isMinion: boolean }> };
  gw: Gateway;
  ordis: NonNullable<Gateway["ordis"]>;
  waAdapter: NonNullable<Gateway["whatsappAdapter"]>;
  transport: ControlledWhatsAppTransport;
  releaseMinion: () => void;
  ledgerFile: string;
}

async function setupWaOnlyRuntime(tag: string, opts: { injectLedgerFile?: boolean } = {}): Promise<WaOnlyRuntime> {
  const dir = freshDir("oi-wa-rc-" + tag + "-");
  let releaseMinion: () => void = () => {};
  const minionGate = new Promise<void>((res) => { releaseMinion = res; });
  const provider = await controlledDelegationProviderHttp({
    script: [
      // (i) the WHATSAPP delegation turn: the Main Brain DELEGATION DECISION.
      { tool_calls: [{ name: "ordis_delegate", args: { task: DELEGATE_TASK, idempotencyHint: "rc-h1-" + tag } }] },
      // (ii) the final answer AFTER the runtime tool execution.
      { content: WA_DELEGATION_REPLY },
    ],
    gateMinion: minionGate,
    minionAnswer: MINION_ANSWER,
  });
  seedGatewayFiles(dir, provider.url);
  const port = await freePort();
  // the boot pass: the REAL identity bootstrap (fresh install).
  const gwBoot = await startGatewayWaOnly(dir, port, new ControlledWhatsAppTransport({ transportId: "rc-boot-" + tag }));
  try {
    const bootRes = await rpc(port, "ordis.bootstrap");
    assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  } finally {
    await gwBoot.stop();
  }
  const transport = new ControlledWhatsAppTransport({ transportId: "rc-main-" + tag });
  const ledgerFile = join(dir, "whatsapp", "outbound", "ordis-outbound-deliveries.json");
  const waTransport: WhatsAppTransport = opts.injectLedgerFile ? new InjectingControlledTransport(transport, ledgerFile) : transport;
  const gw = await startGatewayWaOnly(dir, port, waTransport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed (the D-001 opt-in)");
  const waAdapter = gw.whatsappAdapter;
  assert.ok(waAdapter, "the WHATSAPP channel IS composed by the REAL Gateway");
  assert.equal(gw.telegramAdapter, null, "the TELEGRAM channel is NOT composed (the whatsapp-only composition — the SHARED channel dispatch ledger does NOT exist)");
  // ---- the OPERATIONAL WhatsApp pairing (the issue RPC + the INBOUND
  //      redemption through an ACTUAL authenticated webhook). ----
  const issueRes = await rpc(port, "channel.pairing.issue", { channel: "whatsapp", conversationId: OWNER_WA });
  assert.equal(issueRes.ok, true, "the whatsapp pairing issue succeeds through the REAL authenticated surface");
  const issued = issueRes.result as { pairingId?: string };
  const pairPost = await postSignedWaWebhook(port, officialWaWebhook("wamid-rc-gw-pair-" + tag, issued.pairingId as string));
  assert.equal(pairPost.status, 200, "the pairing webhook is acked");
  assert.equal(pairPost.body.processed, 1, "the code message is consumed by the INBOUND redemption");
  assert.ok(waAdapter.resolveDestination(OWNER_WA), "the conversation IS in the RUNTIME destination registry");
  // ---- the DELEGATION: the RUNTIME produces the mission. ----
  const taskPost = await postSignedWaWebhook(port, officialWaWebhook("wamid-rc-gw-task-" + tag, WA_TASK_TEXT));
  assert.equal(taskPost.status, 200, "the task webhook is acked");
  assert.equal(taskPost.body.processed, 1, "the task message traversed the composed path");
  const missions = await boundedWait(
    () => { const m = ordis.listMissions(PRINCIPAL); return m.ok ? { count: m.value.length, first: m.value[0] ?? null } : null; },
    (m) => m.count === 1,
    15000,
    "the RUNTIME produced EXACTLY ONE mission (the delegation decision) (" + tag + ")",
  );
  const missionId = String(missions.first?.missionId ?? "");
  assert.ok(missionId, "the mission identity is runtime-derived");
  // the lifecycle-generated CONVERSATIONAL reply (free-form INSIDE the
  // window — the webhook message opened it).
  await boundedWait(
    () => transport.sends().filter((s) => s.template === undefined).length >= 1 ? { ok: true } : null,
    () => true,
    10000,
    "the lifecycle-generated conversational reply reached the WhatsApp transport (" + tag + ")",
  );
  return { dir, port, provider, gw, ordis, waAdapter, transport, releaseMinion, ledgerFile };
}// ============================================================================
// WA-CE-R06 — SINGLE_AUTHORITATIVE_DISPATCH (the REAL-Gateway whatsapp-only
// witness): ONE durable dispatch claim on the destination's AUTHORITATIVE
// ledger (the whatsapp vertical ledger) — the host-authorized template is
// bound AT the reservation and the SAME claim is settled ONCE. NO second
// claim exists for the same external effect (pre-fix: the lifecycle
// consulted the SHARED ledger — NOT composed under a whatsapp-only gateway
// => the terminal notification REFUSED and the subscription NEVER reached
// delivered; AND the vertical reservation created a SECOND claim).
// ============================================================================

test("WA-CE-R06: the REAL-Gateway whatsapp-only witness — the terminal notification reserves ONE claim on the destination's AUTHORITATIVE ledger (the whatsapp vertical ledger), binds the host-authorized template THERE and settles the SAME claim; the SHARED ledger carries NO claim", async (t) => {
  const rt = await setupWaOnlyRuntime("r06", {});
  t.after(async () => {
    rt.releaseMinion();
    await sleep(200);
    rt.provider.close();
    try { await rt.gw.stop(); } catch { /* noop */ }
    rmSync(rt.dir, { recursive: true, force: true });
  });
  const ordis = rt.ordis;
  const missions = ordis.listMissions(PRINCIPAL);
  assert.ok(missions.ok && missions.value.length === 1, "EXACTLY ONE runtime-produced mission");
  const missionId = String(missions.value[0].missionId);
  // the EXPLICIT authorized whatsapp destination (verified at creation).
  const sub = ordis.subscribeToMission({ principalId: PRINCIPAL, scope: { missionId }, triggerStates: ["outcome_recorded"], destination: WA_DEST });
  // the gate release: the mission completes -> the journal records the
  // outcome -> the D-001 lifecycle notifies. THE TEST NEVER INVOKES it.
  rt.releaseMinion();
  let subDelivered: { state: string };
  try {
    subDelivered = await boundedWait(
      () => { const s = ordis.subscriptions.get(sub.subscriptionId); return s ? { state: String(s.state) } : null; },
      (s) => s.state === "delivered",
      30000,
      "the RUNTIME lifecycle delivers the terminal notification to the WHATSAPP destination",
    );
  } catch (err) {
    // FAILURE DISCLOSURE: dump the notify/outbound audit trail (the
    // refusal reason is the FIRST diagnostic).
    const auditTail = await rpc(rt.port, "logs.audit", { limit: 500 });
    const events = ((auditTail.result as { events?: Array<Record<string, unknown>> } | undefined)?.events ?? []) as Array<Record<string, unknown>>;
    const interesting = events.filter((e) => /notify|outbound|journal|subscription|mission/i.test(String(e.event ?? "")));
    console.error("R06 DIAGNOSTIC audit:", JSON.stringify(interesting.slice(-40)));
    throw err;
  }
  assert.equal(subDelivered.state, "delivered", "the subscription reached the TERMINAL delivered state (the SINGLE authoritative claim settled ONCE)");
  // (1) EXACTLY ONE template send (the official PROACTIVE shape — WA-09).
  const templateSends = rt.transport.sends().filter((s) => s.template !== undefined);
  assert.equal(templateSends.length, 1, "EXACTLY ONE template send");
  assert.equal(templateSends[0].destination, OWNER_WA, "the gated delivery targets the RUNTIME-resolved conversation");
  assert.equal(templateSends[0].template?.name, TEMPLATE_NAME, "the official TEMPLATE name is the host-authorized one");
  // (2) THE SINGLE AUTHORITATIVE DISPATCH CLAIM on the destination's
  //     AUTHORITATIVE ledger (the whatsapp vertical ledger): destination +
  //     FULL payload (the host-authorized template bound AT the
  //     reservation); settled EXACTLY ONCE.
  // the MISSION-NOTIFICATION claims ONLY (the lifecycle-generated
  // conversational replies are a SEPARATE concern — the SINGLE-CLAIM
  // invariant covers the terminal notification).
  const waClaims = (JSON.parse(readFileSync(rt.ledgerFile, "utf8")) as { records: Array<Record<string, unknown>> }).records.filter((r) => r.kind === "mission_notification" && r.authorizedDestination === WA_DEST);
  assert.equal(waClaims.length, 1, "EXACTLY ONE durable dispatch claim exists for the whatsapp destination (UNIQUE — NO double reservation for one external effect)");
  const waClaim = waClaims[0];
  assert.equal(waClaim?.kind, "mission_notification", "the single claim is the mission_notification claim");
  assert.equal(waClaim?.state, "sent", "the single claim is settled by the ledger dispatch (the claim NEVER dangles)");
  const waClaimDetail = (waClaim?.detail ?? {}) as Record<string, unknown>;
  assert.ok(waClaimDetail.authorizedTemplate !== undefined, "the claim BINDS the host-authorized template surface AT THE RESERVATION (the claim is the payload authority)");
  assert.equal((waClaimDetail.authorizedTemplate as { name?: string } | undefined)?.name, TEMPLATE_NAME, "the bound template is the host-authorized official template");
  assert.equal(waClaimDetail.subscriptionId, sub.subscriptionId, "the claim correlates to the SAME subscription");
  assert.equal(waClaimDetail.missionId, missionId, "the claim correlates to the SAME runtime-produced mission");
  // (3) NO second claim on the SHARED channel dispatch ledger (the
  //     whatsapp-only composition does NOT compose it AT ALL).
  const sharedFile = join(rt.dir, "outbound", "ordis-outbound-deliveries.json");
  const sharedClaims = existsSync(sharedFile)
    ? (JSON.parse(readFileSync(sharedFile, "utf8")) as { records: Array<Record<string, unknown>> }).records.filter((r) => r.authorizedDestination === WA_DEST)
    : [];
  assert.equal(sharedClaims.length, 0, "the SHARED ledger carries NO dispatch claim for the whatsapp destination (ONE settlement per external effect)");
});// ============================================================================
// WA-CE-R07 — the FAILED durable settlement: the claim SURVIVES (the
// ownership is HELD — quiescence BLOCKED), a SECOND notification REFUSES
// with ZERO resend, and the explicit resolution after the restore is
// DURABLE (NO blind resend; premature ownership release FORBIDDEN).
// ============================================================================

test("WA-CE-R07: a FAILED durable settlement (the ledger store path is a DIRECTORY at settlement time) keeps the claim LIVE + BLOCKS quiescence + REFUSES a second notification with ZERO resend; the restored explicit resolution is DURABLE", async (t) => {
  const rt = await setupWaOnlyRuntime("r07", { injectLedgerFile: true });
  t.after(async () => {
    rt.releaseMinion();
    await sleep(200);
    rt.provider.close();
    // restore the store path so the gateway drain/quiesce can complete.
    try { rmSync(rt.ledgerFile, { recursive: true, force: true }); } catch { /* noop */ }
    try { await rt.gw.stop(); } catch { /* noop */ }
    rmSync(rt.dir, { recursive: true, force: true });
  });
  const ordis = rt.ordis;
  const missions = ordis.listMissions(PRINCIPAL);
  assert.ok(missions.ok && missions.value.length === 1, "EXACTLY ONE runtime-produced mission");
  const missionId = String(missions.value[0].missionId);
  const sub = ordis.subscribeToMission({ principalId: PRINCIPAL, scope: { missionId }, triggerStates: ["outcome_recorded"], destination: WA_DEST });
  rt.releaseMinion();
  // the terminal notification rides the template shape; the FIRST template
  // send injects the settlement failure (the store path becomes a
  // DIRECTORY).
  try {
    await boundedWait(
      () => rt.transport.sends().filter((s) => s.template !== undefined).length >= 1 ? { ok: true } : null,
      () => true,
      30000,
      "the terminal notification reached the transport (the settlement failure was injected at the template send)",
    );
  } catch (err) {
    // FAILURE DISCLOSURE: dump the notify/outbound audit trail (the
    // refusal reason is the FIRST diagnostic).
    const auditTail = await rpc(rt.port, "logs.audit", { limit: 500 });
    const events = ((auditTail.result as { events?: Array<Record<string, unknown>> } | undefined)?.events ?? []) as Array<Record<string, unknown>>;
    const interesting = events.filter((e) => /notify|outbound|journal|subscription|mission/i.test(String(e.event ?? "")));
    console.error("R07 DIAGNOSTIC audit:", JSON.stringify(interesting.slice(-40)));
    throw err;
  }
  // (1) EXACTLY ONE transport call for the notification (NO resend).
  const templateSends = rt.transport.sends().filter((s) => s.template !== undefined);
  assert.equal(templateSends.length, 1, "EXACTLY ONE template send (the settlement failure NEVER triggers a blind resend)");
  // (2) the claim SURVIVES the failed settlement: the in-memory ROLLBACK
  //     keeps the record delivery_reserved + the LIVE exclusive claim
  //     (premature ownership release FORBIDDEN).
  const recs = rt.waAdapter.outboundLedger.list();
  // the MISSION-NOTIFICATION claim ONLY (the lifecycle-generated
  // conversational replies are a SEPARATE concern).
  const claim = recs.find((r) => r.kind === "mission_notification" && r.authorizedDestination === WA_DEST);
  assert.ok(claim, "the claim SURVIVES the failed settlement");
  assert.equal(claim?.state, "delivery_reserved", "the claim is STILL delivery_reserved (the failed settlement was ROLLED BACK — NOT a durable settlement)");
  assert.ok(claim?.dispatchClaim, "the exclusive dispatch claim is KEPT (the ownership is HELD)");
  // (3) quiescence is BLOCKED (the pending settlement keeps ownership).
  const q1 = await rt.waAdapter.quiesce(300);
  assert.equal(q1.quiescent, false, "a PENDING settlement BLOCKS quiescence (ownership HELD — fail closed)");
  assert.ok(q1.pendingSettlement >= 1, "the pending settlement is TRACKED (pendingSettlement >= 1)");
  // the subscription did NOT reach the terminal delivered state.
  const subState = ordis.subscriptions.get(sub.subscriptionId);
  assert.ok(subState && String(subState.state) !== "delivered", "the subscription did NOT reach delivered (the settlement FAILED)");
  // (4) a SECOND notification REFUSES with ZERO resend (the LIVE claim is
  //     exclusive — NO blind resend).
  const second = await ordis.notifyMissionOutcomeViaChannel(sub.subscriptionId, missionId);
  assert.equal(second.ok, false, "the SECOND notification REFUSES (the LIVE exclusive claim blocks it)");
  assert.equal(rt.transport.sends().filter((s) => s.template !== undefined).length, 1, "ZERO resend for the second notification");
  // (5) the RESTORE: the store path is a file again => the EXPLICIT
  //     resolution is DURABLE (the claim NEVER dangles after the
  //     intervention).
  rmSync(rt.ledgerFile, { recursive: true, force: true });
  const resolved = rt.waAdapter.outboundLedger.markUncertain(claim!.deliveryId, "R07: the explicit resolution after the settlement-failure witness (the store path was a DIRECTORY at settlement time)");
  assert.equal(resolved.state, "delivery_uncertain", "the explicit uncertainty is recorded");
  assert.equal(resolved.dispatchClaim, undefined, "the dispatch claim is RESOLVED (never left dangling)");
  const durableRaw = JSON.parse(readFileSync(rt.ledgerFile, "utf8")) as { records: Array<Record<string, unknown>> };
  const durableRec = durableRaw.records.find((r) => r.deliveryId === claim!.deliveryId);
  assert.ok(durableRec, "the resolution is DURABLE (the store file carries it)");
  assert.equal(durableRec?.state, "delivery_uncertain", "the durable record carries the explicit uncertainty");
  // (6) quiescence completes after the durable resolution (the ownership
  //     ended AT the durable settlement).
  const q2 = await rt.waAdapter.quiesce(2000);
  assert.equal(q2.quiescent, true, "the durable resolution releases the ownership (quiescence completes)");
  assert.equal(q2.pendingSettlement, 0, "NO pending settlement remains");
  // (7) NO blind resend at ANY point: the total template-send count is 1.
  assert.equal(rt.transport.sends().filter((s) => s.template !== undefined).length, 1, "the template send count NEVER grew (NO blind resend)");
});