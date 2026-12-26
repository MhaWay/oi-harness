// WC10 — connect-a-model-and-use verification: the REAL Gateway is started on a
// loopback port and pointed at a LOCAL OpenAI-compatible test double (no real
// model, no network). The installed path is exercised end to end: provider
// discovery (models.fetch), provider/model configuration (settings.save), a live
// model probe (models.test -> chatOnce -> the double) and the governed wizard
// config surface. This proves the tester can install OI, connect a model and use
// it through the normal app paths (REV-G-001-83 §9 milestone).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";

const TEST_TOKEN = "wc10-connect-test-token-0123456789abcdef";
const DOUBLE_MODEL_ID = "local-double-model";

/** Allocate a free loopback port (bind, read, release). */
function allocPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => (port > 0 ? resolve(port) : reject(new Error("no loopback port allocated"))));
    });
  });
}

/** One admin RPC over the live /api WebSocket (token auth), mirroring client.js. */
function callRpc(port: number, token: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + encodeURIComponent(token));
    const id = "wc10-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("rpc timeout " + method)); }, 15000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: unknown };
      if (m.type !== "rpc:res" || m.id !== id) return;
      clearTimeout(timer); try { s.close(); } catch { /* noop */ }
      if (m.error !== undefined) rejectPromise(new Error(String(m.error)));
      else resolvePromise(m.result);
    });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** A minimal LOCAL OpenAI-compatible test double: GET /v1/models + POST /v1/chat/completions.
 *  No real model, no network — it stands in for the tester's provider endpoint. */
function startModelDouble(): Promise<{ port: number; close: () => Promise<void>; hits: { models: number; chat: number } }> {
  return new Promise((resolve, reject) => {
    const hits = { models: 0, chat: 0 };
    const srv = createServer((req, res) => {
      const url = req.url ?? "";
      if (req.method === "GET" && /\/(v1\/)?models$/.test(url)) {
        hits.models += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: DOUBLE_MODEL_ID, object: "model" }] }));
        return;
      }
      if (req.method === "POST" && /\/(v1\/)?chat\/completions$/.test(url)) {
        hits.chat += 1;
        let body = "";
        req.on("data", (c) => { body += String(c); });
        req.on("end", () => {
          let parsed: { model?: string } = {};
          try { parsed = JSON.parse(body || "{}"); } catch { /* noop */ }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            id: "chatcmpl-local-double",
            object: "chat.completion",
            model: parsed.model ?? DOUBLE_MODEL_ID,
            choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 },
          }));
        });
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as AddressInfo;
      resolve({
        port: addr.port,
        hits,
        close: () => new Promise((r) => srv.close(() => r())),
      });
    });
  });
}

test("WC10 — connect a model and use it through the installed path (REV-G-001-83 §9)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wc10-"));
  const double = await startModelDouble();
  const port = await allocPort();
  const gw = new Gateway(
    { port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TEST_TOKEN },
    dir,
  );
  await gw.start();
  try {
    const baseUrl = "http://127.0.0.1:" + double.port + "/v1";

    // WC10-01 — provider discovery against the local double (models.fetch).
    const fetched = (await callRpc(port, TEST_TOKEN, "models.fetch", { baseUrl })) as { models: string[] };
    assert.ok(Array.isArray(fetched.models), "WC10-01: models.fetch returns a list");
    assert.ok(fetched.models.includes(DOUBLE_MODEL_ID), "WC10-01: discovered model id present");
    assert.ok(double.hits.models >= 1, "WC10-01: the double received the discovery request");

    // WC10-02 — configure the provider + default model (settings.save).
    const saved = (await callRpc(port, TEST_TOKEN, "settings.save", {
      settings: {
        providers: [{ id: "local-double", name: "Local Double", baseUrl, models: [{ id: DOUBLE_MODEL_ID }] }],
        default: { providerId: "local-double", modelId: DOUBLE_MODEL_ID, effort: "none" },
      },
    })) as { ok: boolean };
    assert.equal(saved.ok, true, "WC10-02: settings.save accepted");

    // WC10-03 — the configured provider/model is readable back (settings.get).
    const got = (await callRpc(port, TEST_TOKEN, "settings.get", {})) as { providers: Array<{ id: string; baseUrl: string }>; default?: { providerId: string; modelId: string } };
    assert.ok(got.providers.some((p) => p.id === "local-double"), "WC10-03: provider persisted");
    assert.equal(got.default?.providerId, "local-double", "WC10-03: default provider set");
    assert.equal(got.default?.modelId, DOUBLE_MODEL_ID, "WC10-03: default model set");

    // WC10-04 — live model probe through the installed dispatch (models.test -> chatOnce -> double).
    const tested = (await callRpc(port, TEST_TOKEN, "models.test", { providerId: "local-double", modelId: DOUBLE_MODEL_ID })) as { text: string };
    assert.equal(tested.text, "OK", "WC10-04: model probe returns the assistant reply");
    assert.ok(double.hits.chat >= 1, "WC10-04: the double received the chat completion");

    // WC10-05 — the governed wizard config surface is reachable on the same install.
    const turn = (await callRpc(port, TEST_TOKEN, "wizard.render", {})) as { step: string };
    assert.equal(turn.step, "welcome", "WC10-05: wizard surface live on the installed gateway");
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    await double.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
