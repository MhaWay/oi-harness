// WC09 — installed-path verification for the Wizard Chat: the REAL Gateway is
// started on a loopback port and the installed serving path is exercised end
// to end — HTTP GET /wizard + /assets/* and the wizard.* RPC over the live
// /api WebSocket. This proves the installed surface (not a unit double) wires
// the backend-driven controller to the consolidated WizardService (WC-BC01).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";

const TEST_TOKEN = "wc09-installed-test-token-0123456789abcdef";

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
    const id = "wc09-" + Math.random().toString(36).slice(2);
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

test("WC09 — installed path: /wizard + assets served and wizard.* live over WS (REV-G-001-83 WC-BC01)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-wc09-"));
  const port = await allocPort();
  const gw = new Gateway(
    { port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TEST_TOKEN },
    dir,
  );
  await gw.start();
  try {
    const base = "http://127.0.0.1:" + port;

    // WC09-01 — /wizard serves the backend-driven HTML (no simulated inline flow).
    const wizRes = await fetch(base + "/wizard");
    assert.equal(wizRes.status, 200, "WC09-01: /wizard responds 200");
    const wizHtml = await wizRes.text();
    assert.ok(wizHtml.includes("/assets/client.js"), "WC09-01: loads client.js");
    assert.ok(wizHtml.includes("/assets/wizard-chat.js"), "WC09-01: loads wizard-chat.js");
    assert.ok(!wizHtml.includes("function screen1("), "WC09-01: simulated prototype flow removed");

    // WC09-02 — the controller + client assets are served from UI_DIR.
    const ctrlRes = await fetch(base + "/assets/wizard-chat.js");
    assert.equal(ctrlRes.status, 200, "WC09-02: wizard-chat.js responds 200");
    const ctrlJs = await ctrlRes.text();
    assert.ok(ctrlJs.includes("wizard.handleTurn"), "WC09-02: controller drives wizard.handleTurn");
    assert.ok(ctrlJs.includes("wizard.render"), "WC09-02: controller drives wizard.render");
    const clientRes = await fetch(base + "/assets/client.js");
    assert.equal(clientRes.status, 200, "WC09-02: client.js responds 200");

    // WC09-03 — wizard.render over the installed WS path returns the welcome turn.
    const turn = (await callRpc(port, TEST_TOKEN, "wizard.render", {})) as {
      step: string; messages: string[]; expect: string;
    };
    assert.equal(turn.step, "welcome", "WC09-03: initial step is welcome");
    assert.ok(Array.isArray(turn.messages) && turn.messages.length > 0, "WC09-03: welcome turn has messages");

    // WC09-04 — wizard.handleTurn over WS advances the conversation (real backend).
    // The model is chosen RIGHT AFTER the name (REV-G-001-85): welcome -> model-connect.
    const afterName = (await callRpc(port, TEST_TOKEN, "wizard.handleTurn", {
      input: { kind: "free-text", text: "Manu" },
    })) as { step: string };
    assert.equal(afterName.step, "model-connect", "WC09-04: handleTurn advances welcome -> model-connect");
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  }
});
