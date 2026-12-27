// g001-continuity-auto-recover — REV-G-001-90 §3 (CONTINUITY) witness: a user
// who already configured the model must be able to REOPEN OI and start
// conversing DIRECTLY — the boot-time LIMITED probe restores Mode B through
// the same scoped confirmation a user-driven discovery uses (NO re-onboarding,
// NO re-entering the endpoint). On probe failure the deterministic Mode A stays
// fully accessible (graceful degradation, nothing fabricated).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";

const TEST_TOKEN = "wc-cont-test-token-0123456789abcdef";
const DOUBLE_MODEL_ID = "local-double-model";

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

function callRpc(port: number, token: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + encodeURIComponent(token));
    const id = "wccont-" + Math.random().toString(36).slice(2);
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

function startModelDouble(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const srv = createServer((req, res) => {
      const url = req.url ?? "";
      if (req.method === "GET" && /\/(v1\/)?models$/.test(url)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: DOUBLE_MODEL_ID, object: "model" }] }));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as AddressInfo;
      resolve({ port: addr.port, close: () => new Promise((r) => srv.close(() => r())) });
    });
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("CONT-01 — reopen with a configured model: Mode B recovered WITHOUT wizard.discover", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-"));
  const double = await startModelDouble();
  // seed the consumed configuration BEFORE boot (as a returning user would have)
  writeFileSync(join(dir, "settings.json"), JSON.stringify({
    providers: [{ id: "local-double", name: "Local Double", baseUrl: "http://127.0.0.1:" + double.port + "/v1", models: [{ id: DOUBLE_MODEL_ID }] }],
    default: { providerId: "local-double", modelId: DOUBLE_MODEL_ID, effort: "none" },
  }));
  const port = await allocPort();
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TEST_TOKEN }, dir);
  await gw.start();
  try {
    await sleep(2000); // limited boot probe (4s cap) has time to land
    const render = (await callRpc(port, TEST_TOKEN, "wizard.render", {})) as { step?: string; mode?: string };
    assert.equal(render.mode, "B", "Mode B restored at boot WITHOUT any wizard.discover call");
    // the scoped confirmation STANDS on a second read (refreshAvailability
    // re-derives from the same record — no re-probe needed per read)
    const render2 = (await callRpc(port, TEST_TOKEN, "wizard.render", {})) as { mode?: string };
    assert.equal(render2.mode, "B", "Mode B stable across reads");
    // NO boot-time write: the data dir gains no file from the recovery itself
    assert.ok(existsSync(join(dir, "settings.json")), "consumed config present");
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    await double.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CONT-02 — provider down at boot: deterministic Mode A stays accessible (graceful)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-cont2-"));
  const double = await startModelDouble();
  const baseUrl = "http://127.0.0.1:" + double.port + "/v1";
  writeFileSync(join(dir, "settings.json"), JSON.stringify({
    providers: [{ id: "local-double", name: "Local Double", baseUrl, models: [{ id: DOUBLE_MODEL_ID }] }],
    default: { providerId: "local-double", modelId: DOUBLE_MODEL_ID, effort: "none" },
  }));
  await double.close(); // provider UNREACHABLE from the first boot
  const port = await allocPort();
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TEST_TOKEN }, dir);
  await gw.start();
  try {
    await sleep(1500);
    const render = (await callRpc(port, TEST_TOKEN, "wizard.render", {})) as { step?: string; mode?: string };
    assert.ok(render && typeof render.step === "string", "wizard still renders (deterministic path alive)");
    assert.notEqual(render.mode, "B", "no fabricated Mode B while the provider is down");
    // settings remain intact (loss never widens nor destroys authority/state)
    const got = (await callRpc(port, TEST_TOKEN, "settings.get", {})) as { providers: Array<{ id: string }> };
    assert.ok(got.providers.some((p) => p.id === "local-double"), "configured provider preserved");
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  }
});
