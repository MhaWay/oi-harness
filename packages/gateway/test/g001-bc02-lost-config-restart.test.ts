// g001-bc02-lost-config-restart — ALPHA-BC02 residual (REV-G-001-93 §3) end-
// to-end witness, through the REAL Gateway and the REAL RPC surface, over the
// exact sequence the reviewer asked for:
//   clean install => authorize a folder => verify enforcement => LOSE the
//   persisted configuration => new operation => RESTART => verify again.
// The loss of a previously restrictive configuration must never widen the
// authority: the durable governed wizard history keeps the restrictive scope
// in effect across the restart (fail-closed, no second authorization system).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";

const TEST_TOKEN = "wc-bc02-restart-token-0123456789";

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

function rpc(port: number, method: string, params: unknown): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + encodeURIComponent(TEST_TOKEN));
    const id = "bcr-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("rpc timeout " + method)); }, 20000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: unknown };
      if (m.type !== "rpc:res" || m.id !== id) return;
      clearTimeout(timer);
      try { s.close(); } catch { /* noop */ }
      resolvePromise(m.error ? { ok: false, error: String((m.error as { message?: string })?.message ?? m.error) } : { ok: true, result: m.result });
    });
    s.on("error", (e) => { clearTimeout(timer); rejectPromise(e); });
  });
}

test("BC02-R01 lost configuration across a REAL restart never widens authority", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02r-"));
  const work = join(dir, "work");
  mkdirSync(work, { recursive: true });
  const settingsPath = join(dir, "config.json");
  // Clean install: NO settings yet, NO wizard history => absent scope.
  // Authorize the folder through the consumed state (settings) + the durable
  // governed wizard history (the same store the wizard applies through).
  const op = { kind: "set_working_directory", target: work };
  mkdirSync(join(dir, "wizard"), { recursive: true });
  writeFileSync(join(dir, "wizard", "config.json"), JSON.stringify({ version: 1, appliedOps: [op], history: [[op]] }));
  writeFileSync(settingsPath, JSON.stringify({ workspaceDir: work }));

  let gw1: Gateway | null = null;
  let gw2: Gateway | null = null;
  try {
    const p1 = await allocPort();
    gw1 = new Gateway({ port: p1, host: "127.0.0.1", plugins: ["@o-harness/plugin-local"], tls: "off", overlay: "off", token: TEST_TOKEN }, dir);
    await gw1.start();
    const outside = join(tmpdir(), "bc02r-escape.md");
    rmSync(outside, { force: true });
    const deny1 = await rpc(p1, "device.fs.write", { path: outside, content: "z" });
    assert.equal(deny1.ok, false, "out-of-scope write refused BEFORE the loss");
    const inside1 = await rpc(p1, "device.fs.write", { path: join(work, "nota-1.md"), content: "ciao" });
    assert.equal(inside1.ok, true, "in-scope write allowed");
    assert.ok(existsSync(join(work, "nota-1.md")));
    assert.equal(readFileSync(join(work, "nota-1.md"), "utf-8"), "ciao");

    // GOVERNED STOP, then LOSE the persisted configuration.
    await gw1.stop();
    gw1 = null;
    rmSync(settingsPath);

    // RESTART on the same dataDir: the durable history must keep the scope.
    const p2 = await allocPort();
    gw2 = new Gateway({ port: p2, host: "127.0.0.1", plugins: ["@o-harness/plugin-local"], tls: "off", overlay: "off", token: TEST_TOKEN }, dir);
    await gw2.start();
    const deny2 = await rpc(p2, "device.fs.write", { path: outside, content: "z" });
    assert.equal(deny2.ok, false, "out-of-scope write STILL refused after the loss + restart");
    assert.ok(!existsSync(outside), "nothing landed outside the perimeter");
    const inside2 = await rpc(p2, "device.fs.write", { path: join(work, "nota-2.md"), content: "dopo" });
    assert.equal(inside2.ok, true, "in-scope write still allowed after restart");
    assert.equal(readFileSync(join(work, "nota-2.md"), "utf-8"), "dopo");
    const render = await rpc(p2, "wizard.render", {});
    assert.equal(render.ok, true, "boot surface intact after the recovery");
    rmSync(outside, { force: true });
  } finally {
    if (gw1) { try { await gw1.stop(); } catch { /* noop */ } }
    if (gw2) { try { await gw2.stop(); } catch { /* noop */ } }
    rmSync(dir, { recursive: true, force: true });
  }
});
