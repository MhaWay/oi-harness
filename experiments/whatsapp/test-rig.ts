/**
 * G001-P16-C — SHARED RIG HELPERS for the P16-C host-integration
 * witnesses (EXPERIMENTAL). The REAL Gateway rig pattern (the P16-A
 * E-BC03 central-witness pattern): the REAL composition + the REAL
 * ChatRuntime + the REAL stores; the ONLY double is the NAMED provider
 * HTTP double below (a transport-level double — it records the RAW
 * request body of EVERY inference and answers with a deterministic
 * scripted reply; a refused turn NEVER reaches it). DYNAMIC OS-assigned
 * port (config port 0; read back via gw.boundPort). NO network beyond
 * the loopback provider double; the WhatsApp client library is NEVER
 * imported or installed.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. EXPERIMENTAL ONLY.
 */

import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { deriveConversationScopeKey } from "../../packages/gateway/src/ordis-integration.ts";
import type { ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";

export const P16C_TOKEN = "p16c-token";
export const P16C_HOST_PRINCIPAL = "admin";
export const P16C_ANSWER = "P16C-ANSWER";

/** The provider HTTP double (DISCLOSED: transport-level double ONLY —
 *  the SAME pattern the P16-A witness uses). Records the RAW request
 *  body of EVERY inference; answers with the deterministic scripted
 *  reply. `delayMs` (optional) holds EVERY chat-completions response
 *  for the given time (the in-flight-turn revocation witness). */
export function controlledProviderHttp(opts: { delayMs?: number } = {}): Promise<{ url: string; close: () => void; requests: Array<{ body: string }> }> {
  const requests: Array<{ body: string }> = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", () => {
        const method = req.method ?? "GET";
        const urlPath = (req.url ?? "/").replace(/\?.*$/, "");
        const answer = () => {
          if (/\/v1\/chat\/completions\/?$/.test(urlPath)) {
            requests.push({ body });
            const stream = /"stream"\s*:\s*true/.test(body);
            const content = P16C_ANSWER;
            if (!stream) {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
              return;
            }
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write("data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n");
            res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
            res.write("data: [DONE]\n\n");
            res.end();
            return;
          }
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "not found" }));
        };
        if (method === "GET" && /\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "p16c-model", max_model_len: 32768 }] }));
          return;
        }
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        const delay = opts.delayMs ?? 0;
        if (delay > 0) setTimeout(answer, delay);
        else answer();
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } }, requests });
    });
  });
}

/** Seed the persisted gateway files (the P16-A pattern). */
export function seedGatewayFiles(dir: string, providerUrl: string): void {
  const settings = {
    providers: [{
      id: "p16cprov",
      name: "p16cprov",
      baseUrl: providerUrl,
      models: [{ id: "p16c-model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "p16cprov", modelId: "p16c-model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** The authenticated HTTP RPC helper (the REAL authenticated surface;
 *  the token-authenticated caller IS the runtime-authenticated host
 *  principal "admin"). */
export async function rpc(port: number, method: string, params: Record<string, unknown> = {}): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close", authorization: "Bearer " + P16C_TOKEN };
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
    }
  }
  throw lastErr;
}

/** ONE governed chat.send turn on the REAL authenticated surface (the
 *  SAME shared seam the channel governedTurn hook rides). */
export async function sendGovernedRpc(port: number, message: string): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return rpc(port, "chat.send", { message, governed: true });
}

/** The ZERO-mutation snapshot: the SESSION store file set + the
 *  principal-context BINDING store file (the doubled ordis/ordis/
 *  layout — the P15-B/P16-A witness surface). */
export function storeSnapshot(dir: string): { sessionFiles: string; binding: string | null } {
  const sessionsDir = join(dir, "sessions");
  const files = existsSync(sessionsDir) ? readdirSync(sessionsDir).filter((f) => f.endsWith(".json")).sort() : [];
  const bindingFile = join(dir, "ordis", "ordis", "principal-context-bindings.json");
  const binding = existsSync(bindingFile) ? readFileSync(bindingFile, "utf-8") : null;
  return { sessionFiles: files.join("\n"), binding };
}

/** The STABILIZED snapshot (the gateway's own housekeeping creates its
 *  sessions asynchronously right after start — poll until stable). */
export async function stableStoreSnapshot(dir: string, timeoutMs = 15000): Promise<{ sessionFiles: string; binding: string | null }> {
  const t0 = Date.now();
  let prev = "";
  for (;;) {
    const cur = storeSnapshot(dir).sessionFiles;
    if (prev !== "" && cur === prev) return storeSnapshot(dir);
    prev = cur;
    if (Date.now() - t0 >= timeoutMs) return storeSnapshot(dir);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export type P16CRig = {
  gw: Gateway;
  dir: string;
  port: number;
  provider: { url: string; close: () => void; requests: Array<{ body: string }> };
};

export interface P16CRigOptions {
  prefix: string;
  /** The p16GovernedConversationScoping config value (undefined => the
   *  gate is ABSENT — the byte-identical baseline). */
  gate?: unknown;
  /** Provider response delay (ms) for the in-flight revocation witness. */
  providerDelayMs?: number;
}

/** The REAL Gateway rig (the P16-A pattern). */
export async function p16cRig(opts: P16CRigOptions, fn: (h: P16CRig) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16c-" + opts.prefix + "-"));
  const provider = await controlledProviderHttp({ delayMs: opts.providerDelayMs });
  seedGatewayFiles(dir, provider.url);
  const gw = new Gateway({
    port: 0,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: P16C_TOKEN,
    presenceGoverned: true,
    presenceOwnerPrincipalId: P16C_HOST_PRINCIPAL,
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 16 },
    accountingAdapter: createDeterministicAccountingAdapter("exact", "p16-c-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    ...(opts.gate !== undefined ? { p16GovernedConversationScoping: opts.gate as Record<string, unknown> } : {}),
  }, dir);
  gw.registry.register({
    id: "local",
    name: "p16c-local",
    kind: "local",
    trusted: true,
    scopes: ["read", "write", "admin"],
    localHandler: () => ({ ok: true, output: "controlled-local-effect" }),
  });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  const port = gw.boundPort;
  try {
    const boot = await rpc(port, "ordis.bootstrap");
    if (!boot.ok) throw new Error("the REAL authenticated bootstrap RPC failed");
    await fn({ gw, dir, port, provider });
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The derived scope key of a binding (fixture derivation). */
export function scopeKeyOf(binding: ChannelBinding): string {
  const r = deriveConversationScopeKey(binding);
  if (!r.ok) throw new Error("fixture derivation refused: " + r.reason);
  return r.value;
}
