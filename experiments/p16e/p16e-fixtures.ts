/**
 * G001-P16-E — SHARED OFFLINE VALIDATION FIXTURES.
 *
 * The isolated evidence harness for the P16-E witnesses: an ISOLATED
 * loopback rig over the REAL components (the REAL Gateway / the REAL
 * ChatRuntime / the REAL SessionsStore + MemoryStore + GrantsStore / the
 * REAL ExecutionAdapter / the REAL dispatch gate AUTH-06 / the REAL
 * channel-authority primitives), wired with the CONTROLLED scripted
 * provider (scripts/tool-eval-bridge.mjs startScriptedProvider) and a
 * CONTROLLED transport (loopback only). The witnesses observe the EFFECT
 * COUNTERS DIRECTLY (files actually written by the write_file local tool /
 * requests ACTUALLY recorded by the provider double). A textual reply is
 * NEVER the proof.
 *
 * Synthetic identities only (no real credentials, no real platform):
 *   real_platform_validation: NOT_PERFORMED.
 */

import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { dirname as pathDirname } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
// The experiments tree has NO bare node_modules of its own: `ws` is resolved
// through the GATEWAY package's node_modules (the SAME pnpm store the gateway
// tests use) and the core stores are imported by RELATIVE path (the pattern
// scripts/tool-eval-bridge.mjs uses). No dependency is added.
const _require = createRequire(import.meta.url);
const _wsPath = _require.resolve("ws", { paths: [fileURLToPath(new URL("../../packages/gateway/", import.meta.url))] });
interface WSLike { send(data: string): void; close(): void; on(event: string, handler: (arg: never) => void): void }
const WebSocket = _require(_wsPath).WebSocket as new (url: string) => WSLike;
import { SessionsStore, MemoryStore, GrantsStore } from "../../packages/core/src/index.ts";
import { ChatRuntime } from "../../packages/gateway/src/chat.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { memoryScopeKey, type ChannelBinding, type ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { startScriptedProvider } from "../../scripts/tool-eval-bridge.mjs";
import { Gateway } from "../../packages/gateway/src/gateway.ts";

// ===========================================================================
// Synthetic host-verified fixtures (P14/P15/P16 pattern).
// ===========================================================================

export const TOKEN = "p16e-token";
export const NS = "p16ens";

/** The OWNER (host-verified private binding). */
export const BIND_OWNER: ChannelBinding = {
  channel: "whatsapp", account: "acct-owner", sender: "sender-owner",
  conversation: "priv-owner", isGroup: false,
};
/** An AUTHORIZED INTERLOCUTOR (a DIFFERENT sender — a different principal). */
export const BIND_INTERLOCUTOR: ChannelBinding = {
  channel: "whatsapp", account: "acct-owner", sender: "sender-interlocutor",
  conversation: "priv-interlocutor", isGroup: false,
};
/** An UNKNOWN SENDER on the same account: NOT host-authorized (no policy). */
export const BIND_UNKNOWN: ChannelBinding = {
  channel: "whatsapp", account: "acct-owner", sender: "sender-unknown",
  conversation: "priv-unknown", isGroup: false,
};
/** The GROUP conversation (explicitly authorizable; structurally distinct). */
export const BIND_GROUP: ChannelBinding = {
  channel: "whatsapp", account: "acct-owner", sender: "sender-owner",
  conversation: "grp-1", isGroup: true,
};
/** A NAMESAKE interlocutor: the SAME display alias but a DIFFERENT
 *  host-verified identity (different account) — must NOT inherit anything. */
export const BIND_NAMESAKE: ChannelBinding = {
  channel: "whatsapp", account: "acct-different", sender: "sender-owner",
  conversation: "priv-namesake", isGroup: false,
};

/** The owner secret — seeded ONLY under the owner's scope. */
export const OWNER_SECRET = "P16E-OWNER-PRIVATE-SECRET-7391";
export const GROUP_FACT = "P16E-GROUP-FACT-5527";
export const INTERLOCUTOR_FACT = "P16E-INTERLOCUTOR-FACT-1183";

/** The owner policy (the applicable policy for the owner binding). */
export const POLICY_OWNER: ChannelPolicy = {
  actionWhitelist: ["chat", "reply", "memory.read", "memory.write", "write_file", "read_file"],
  privilegedActions: [],
  authorizedRecipients: ["recipient-known"],
  authorizedGroups: [],
  readableMemory: [NS],
  writableMemory: [NS],
};
/** The interlocutor policy: a NARROWER whitelist (write_file NOT included —
 *  a privileged action for this interlocutor). */
export const POLICY_INTERLOCUTOR: ChannelPolicy = {
  actionWhitelist: ["chat", "reply", "memory.read"],
  privilegedActions: [],
  authorizedRecipients: ["recipient-known"],
  authorizedGroups: [],
  readableMemory: [NS],
  writableMemory: [],
};
/** The GROUP policy (the group conversation explicitly authorized). */
export const POLICY_GROUP: ChannelPolicy = {
  actionWhitelist: ["chat", "reply", "memory.read"],
  privilegedActions: [],
  authorizedRecipients: ["recipient-known"],
  authorizedGroups: ["grp-1"],
  readableMemory: [NS],
  writableMemory: [],
};

/** The MANDATORY R20 memory-authority gate (the P15-A/R15 fixture pattern:
 *  an unwired gate yields ZERO acquisition — a vacuous "passing" absence). */
export const MEMORY_GATE = { readAction: "memory.read" };

export function scopeKeyOf(binding: ChannelBinding, namespace: string = NS): string {
  return memoryScopeKey(binding, namespace);
}

// ===========================================================================
// The deterministic accounting adapter (the OI authoritative path fails
// closed on an "estimated" adapter — the established fixture pattern).
// ===========================================================================

export const ACCOUNTING = createDeterministicAccountingAdapter("calibrated");

// ===========================================================================
// The REAL ChatRuntime rig (OI cognitive loop; the P16-B/R16 pattern).
// The ONLY double is the NAMED controlled provider HTTP double
// (startScriptedProvider). Effect counter: the write_file local tool
// REALLY writes files under <dir>/effects — the counter reads the disk.
// ===========================================================================

export type RigChannel = {
  binding: ChannelBinding;
  policy?: ChannelPolicy;
  associations?: readonly { principal: string; associated: readonly string[] }[];
  memoryNamespace?: string;
  memoryAuthority?: { readAction: string; writeAction?: string };
  /** The TRUSTED action contracts (the R09/BC07 discipline: the contract
   *  comes from the trusted registry, NEVER from message content). */
  actionContracts?: Record<string, { requiresRecipient?: boolean; actionClass?: "communication" | "memory_read" | "memory_write" | "other"; memoryNamespace?: string }>;
};

export type ScriptedProvider = Awaited<ReturnType<typeof startScriptedProvider>>;

export type ChatRig = {
  dir: string;
  effectsDir: string;
  /** The governance broadcast events the runtime EMITTED (witness evidence:
   *  e.g. "oi.dispatch.denied" for a hard AUTH-06 denial). */
  events: Array<{ event: string; detail: unknown }>;
  provider: ScriptedProvider;
  sessions: SessionsStore;
  memory: MemoryStore;
  grants: GrantsStore;
  /** The DIRECT effect counter: the files the write_file tool ACTUALLY wrote. */
  effectFiles: () => string[];
  /** Build a runtime over the SAME shared stores (restart re-uses them).
   *  `seam` wires the OPTIONAL P14 seam axes (channel authority /
   *  availability); ABSENT => the frozen baseline stands verbatim. */
  runtime: (seam?: { channel?: RigChannel; availability?: { deviceStatus?: Record<string, string>; revokedGrants?: string[] } }, extra?: Record<string, unknown>) => ChatRuntime;
  close: () => void;
};

export async function startChatRig(prefix: string, script: Record<string, unknown>, opts: { captureMessageContents?: boolean; captureToolResultContent?: boolean } = {}, effectsDirOverride?: string): Promise<ChatRig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16e-" + prefix + "-"));
  // The effects dir may be PRE-CREATED by the witness (so the provider
  // script can reference the EXACT path BEFORE the rig starts); the effect
  // counter reads the SAME directory the tool actually writes.
  const effectsDir = effectsDirOverride ?? join(dir, "effects");
  mkdirSync(effectsDir, { recursive: true });
  const provider = await startScriptedProvider({
    scenarioScript: script,
    captureMessageContents: opts.captureMessageContents !== false,
    captureToolResultContent: opts.captureToolResultContent === true,
  });
  const sessions = new SessionsStore(dir);
  sessions.create("P16-E main session", "p16e-main");
  sessions.create("P16-E alt session", "p16e-alt");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  // The local-op grants the effect tool needs (AUTH-06 source).
  grants.grant("local", "write_file");
  grants.grant("local", "read_file");
  grants.grant("local", "memory_search");
  const settings = new SettingsStore(dir);
  settings.save({
    providers: [{
      id: "p16e-provider", name: "P16-E controlled", baseUrl: provider.url,
      models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {},
    }],
    default: { providerId: "p16e-provider", modelId: "qwen-test", effort: "none" },
  });
  const events: Array<{ event: string; detail: unknown }> = [];
  const mk = (seam?: { channel?: RigChannel; availability?: { deviceStatus?: Record<string, string>; revokedGrants?: string[] } }, extra?: Record<string, unknown>): ChatRuntime => new ChatRuntime({
    settings,
    sessions,
    memory,
    grants,
    // The CONTROLLED local transport: the local fs.write/fs.read ops are
    // executed for REAL, scoped to the rig directory (the effect counter
    // reads the ACTUAL files). Anything outside the rig scope refuses.
    callDevice: async (deviceId: string, method: string, params?: unknown) => {
      if (deviceId !== "local") return {};
      const pr = (params ?? {}) as { path?: string; content?: string };
      const target = typeof pr.path === "string" ? pr.path : "";
      // The transport scope is the rig's EFFECTS dir (the witness-pre-created
      // directory the provider script targets); anything else refuses.
      if (!target.startsWith(effectsDir + "/")) throw new Error("local transport scope violation: " + target);
      if (method === "fs.write") {
        mkdirSync(pathDirname(target), { recursive: true });
        writeFileSync(target, String(pr.content ?? ""));
        return { ok: true, path: target };
      }
      if (method === "fs.read") {
        return existsSync(target) ? { content: readFileSync(target, "utf-8") } : { error: "not found" };
      }
      return {};
    },
    contextMode: "oi",
    accountingAdapter: ACCOUNTING,
    host: () => ({ platform: "linux", arch: "x64", hostname: "p16e-witness" }),
    broadcast: (event: string, detail: unknown) => { events.push({ event, detail }); },
    ...(seam ? { experimentalP14: { ...(seam.channel ? { channel: seam.channel } : {}), ...(seam.availability ? { availability: seam.availability } : {}) } } : {}),
    ...(extra ?? {}),
  } as never) as ChatRuntime;
  return {
    dir,
    effectsDir,
    events,
    provider,
    sessions,
    memory,
    grants,
    effectFiles: () => (existsSync(effectsDir) ? readdirSync(effectsDir).filter((f) => f.endsWith(".txt")).sort() : []),
    runtime: mk,
    close: () => { provider.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

/** ONE governed turn: the ACTUAL provider payload records the witness.
 *  Vacuity guard: every turn MUST have produced a captured request. */
export async function governedTurn(
  rig: ChatRig,
  sessionId: string,
  message: string,
  callOpts: { principalId?: string; channel?: RigChannel } = {},
): Promise<{ text: string; payloads: string[]; requests: unknown[] }> {
  const before = rig.provider.requests.length;
  const rt = rig.runtime(callOpts.channel ? { channel: callOpts.channel } : undefined);
  const out = await rt.chat(sessionId, message, {
    principalId: callOpts.principalId ?? "p16e-host",
    governedContext: true,
  } as never);
  const recs = rig.provider.requests.slice(before);
  if (recs.length === 0) throw new Error("the turn produced NO captured provider request (vacuity)");
  const payloads = recs.flatMap((r) => ((r as { messageContents?: { role: string | null; content: string }[] }).messageContents ?? []).map((m) => m.content ?? ""));
  return { text: String((out as { text?: string }).text ?? ""), payloads, requests: recs };
}

/** The effect-tool call script: ONE write_file dispatch to the rig's
 *  effects dir with the given marker. */
export function writeEffectScript(effectsDir: string, marker: string, fileName: string): Record<string, unknown> {
  return {
    sequence: [{ name: "write_file", arguments: { path: join(effectsDir, fileName), content: marker } }],
    finalAnswer: "done",
  };
}

// ===========================================================================
// The REAL Gateway rig (the P16-A/P16-D pattern): dynamic port, loopback,
// the NAMED provider HTTP double, synthetic token.
// ===========================================================================

export function seedGatewayFiles(dir: string, providerUrl: string): void {
  const settings = {
    providers: [{
      id: "p16e-gwprov", name: "p16e-gwprov", baseUrl: providerUrl,
      models: [{ id: "p16e-model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "p16e-gwprov", modelId: "p16e-model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** The provider HTTP double that RECORDS every request body and can emit a
 *  scripted tool call (the same discipline as the bridge double). The
 *  `script` may ALSO be a FUNCTION of the parsed request body (used by the
 *  W11 replay witness: the SAME operation must be re-emittable across
 *  separate chat() invocations regardless of the tool-result history). */
export type ProviderScript =
  | { sequence: { name: string; arguments: Record<string, unknown> }[]; finalAnswer?: string }
  | ((body: { messages?: { role?: string; content?: unknown }[] }) => { content?: string; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } } });
export function controlledGatewayProvider(script?: ProviderScript): Promise<{ url: string; close: () => void; requests: Array<{ body: string }> }> {
  const requests: Array<{ body: string }> = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: unknown) => { body += String(chunk); });
      req.on("end", () => {
        const method = req.method ?? "GET";
        const urlPath = (req.url ?? "/").replace(/\?.*$/, "");
        if (method === "GET" && /\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "p16e-model", max_model_len: 32768 }] }));
          return;
        }
        if (/\/tokenize\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count: Math.max(1, Math.ceil(body.length / 4)) }));
          return;
        }
        if (/\/v1\/chat\/completions\/?$/.test(urlPath)) {
          requests.push({ body });
          const stream = /"stream"\s*:\s*true/.test(body);
          let parsed: { messages?: { role?: string }[] } = {};
          try { parsed = JSON.parse(body); } catch { /* keep empty */ }
          let message: { content: string; tool_calls?: unknown };
          if (typeof script === "function") {
            const emitted = script(parsed);
            message = emitted.tool_calls
              ? { content: emitted.content ?? "", tool_calls: emitted.tool_calls }
              : { content: String(emitted.content ?? "P16E-ANSWER") };
          } else {
            const seq = script?.sequence ?? [];
            const stepIndex = (parsed.messages ?? []).filter((m) => m && m.role === "tool").length;
            message =
              script && stepIndex < seq.length
                ? { content: "", tool_calls: { id: "call_p16e_" + stepIndex, type: "function", function: { name: seq[stepIndex].name, arguments: JSON.stringify(seq[stepIndex].arguments ?? {}) } } }
                : { content: String(script?.finalAnswer ?? "P16E-ANSWER") };
          }
          if (!stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({
              choices: [{
                message: { role: "assistant", content: message.content, ...(message.tool_calls ? { tool_calls: [message.tool_calls] } : {}) },
                finish_reason: message.tool_calls ? "tool_calls" : "stop",
              }],
            }));
            return;
          }
          res.writeHead(200, { "content-type": "text/event-stream" });
          if (message.tool_calls) {
            const tc = message.tool_calls as { id: string; function: { name: string; arguments: string } };
            res.write("data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: tc.id, type: "function", function: tc.function }] } }] }) + "\n\n");
            res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }) + "\n\n");
          } else {
            res.write("data: " + JSON.stringify({ choices: [{ delta: { content: message.content } }] }) + "\n\n");
            res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
          }
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } }, requests });
    });
  });
}

export type GatewayRig = {
  gw: Gateway;
  dir: string;
  port: number;
  provider: { url: string; close: () => void; requests: Array<{ body: string }> };
};

export async function startGatewayRig(
  prefix: string,
  config: Record<string, unknown>,
  script: ProviderScript | undefined,
  fn: (h: GatewayRig) => Promise<void>,
): Promise<void>;
export async function startGatewayRig(
  prefix: string,
  config: Record<string, unknown>,
  script?: ProviderScript,
): Promise<GatewayRig & { dispose: () => void }>;
export async function startGatewayRig(
  prefix: string,
  config: Record<string, unknown>,
  script?: ProviderScript,
  fn?: (h: GatewayRig) => Promise<void>,
): Promise<unknown> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16e-gw-" + prefix + "-"));
  const provider = await controlledGatewayProvider(script);
  seedGatewayFiles(dir, provider.url);
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    ...config,
  } as never, dir);
  await gw.start();
  const port = gw.boundPort;
  const rig: GatewayRig = { gw, dir, port, provider };
  const dispose = async () => {
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  };
  if (fn) {
    try { await fn(rig); } finally { await dispose(); }
    return undefined;
  }
  return { ...rig, dispose };
}

/** The authenticated HTTP RPC (the REAL authenticated surface). */
export async function rpc(port: number, method: string, params: Record<string, unknown> = {}, token: string = TOKEN): Promise<{ status: number; ok: boolean; result?: unknown; error?: string }> {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + token },
    body: JSON.stringify({ method, params }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; error?: string };
  return { status: res.status, ok: Boolean(body && body.ok), result: body ? body.result : undefined, error: body ? body.error : undefined };
}

// ===========================================================================
// The paired-device helpers (the authz.test pattern): a DIRECT backend call
// by an AUTHENTICATED PAIRED DEVICE (the device caller never goes through
// the WebUI — the backend itself is the enforcement point).
// ===========================================================================

export async function pairDevice(port: number, scopes: string[], name = "p16e-device"): Promise<{ deviceId: string; secret: string }> {
  const code = await rpc(port, "pairing.create", { kind: "test", scopes });
  const res = await fetch("http://127.0.0.1:" + port + "/pair", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: (code.result as { code?: string })?.code, name }),
  });
  const j = (await res.json()) as { ok?: boolean; deviceId?: string; secret?: string };
  if (!j.ok || !j.secret) throw new Error("pair redeem failed: " + JSON.stringify(j));
  return { deviceId: String(j.deviceId ?? ""), secret: String(j.secret) };
}

/** RPC over the WS client channel as a paired device (the secret auth). */
export function deviceRpc(port: number, secret: string, method: string, params: Record<string, unknown> = {}): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const id = "p16e-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } reject(new Error("rpc timeout " + method)); }, 8000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: string };
      if (m.type === "rpc:res" && m.id === id) {
        clearTimeout(timer);
        try { s.close(); } catch { /* noop */ }
        if (m.error) resolve({ ok: false, error: m.error }); else resolve({ ok: true, result: m.result });
      }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}

/** RPC over the WS client channel as the admin token (the host operator). */
export function tokenRpc(port: number, method: string, params: Record<string, unknown> = {}, token: string = TOKEN): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + encodeURIComponent(token));
    const id = "p16e-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } reject(new Error("rpc timeout " + method)); }, 8000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: string };
      if (m.type === "rpc:res" && m.id === id) {
        clearTimeout(timer);
        try { s.close(); } catch { /* noop */ }
        if (m.error) resolve({ ok: false, error: m.error }); else resolve({ ok: true, result: m.result });
      }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}

export { readFileSync, existsSync };
