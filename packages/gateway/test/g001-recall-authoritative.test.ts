// g001-recall-authoritative — REV-G-001-92 §1 targeted verifications: the
// permission RECALL must derive from the CURRENT AUTHORITATIVE record, never
// from the model's assumptions or stale information. Five scenarios:
//   RA-01 recall after restart (fresh gateway instance, same data dir);
//   RA-02 modification of the permissions between two conversation turns;
//   RA-03 revocation DURING an open conversation;
//   RA-04 authoritative source unavailable => explicit "non verificabile";
//   RA-05 model answer with NO tool acquisition => the runtime guarantees the
//        per-turn acquisition (the authoritative block is in-context anyway).
// Structural guarantee (not wording-based): every agentic turn re-reads the
// governed record and injects it as a trusted block in the system prompt;
// unreadable source => the block DECLARES the inability to verify.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";

const TEST_TOKEN = "wc-recall-auth-test-token-0123456789";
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
    const id = "wcrec-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("rpc timeout " + method)); }, 20000);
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

/** Local OpenAI-compatible double that CAPTURES the last request body (the
 *  system prompt) and always answers with a PLAIN final message (no tool
 *  calls) — so any authoritative content in-context comes from the RUNTIME. */
function startDouble(): Promise<{ port: number; close: () => Promise<void>; lastSystem: () => string }> {
  let lastBody: { messages?: Array<{ role?: string; content?: unknown }> } | null = null;
  return new Promise((resolve, reject) => {
    const srv = createServer((req, res) => {
      const url = req.url ?? "";
      if (req.method === "GET" && /\/(v1\/)?models$/.test(url)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: DOUBLE_MODEL_ID, object: "model" }] }));
        return;
      }
      if (req.method === "POST" && /\/(v1\/)?chat\/completions$/.test(url)) {
        let body = "";
        req.on("data", (c) => { body += String(c); });
        req.on("end", () => {
          try { lastBody = JSON.parse(body || "{}"); } catch { lastBody = null; }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            id: "chatcmpl-double", object: "chat.completion", model: DOUBLE_MODEL_ID,
            choices: [{ index: 0, message: { role: "assistant", content: "risposta-del-doppio" }, finish_reason: "stop" }],
          }));
        });
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as AddressInfo).port;
      resolve({
        port,
        close: () => new Promise<void>((r) => { srv.close(() => r()); }),
        lastSystem: () => {
          const msgs = lastBody?.messages ?? [];
          const sys = msgs.find((m) => m && m.role === "system");
          return String(sys?.content ?? "");
        },
      });
    });
  });
}

async function bootGateway(dir: string): Promise<{ gw: Gateway; port: number }> {
  const port = await allocPort();
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TEST_TOKEN }, dir);
  await gw.start();
  return { gw, port };
}

async function seedAndDiscover(port: number, doublePort: number): Promise<void> {
  const base = "http://127.0.0.1:" + doublePort + "/v1";
  await callRpc(port, TEST_TOKEN, "settings.save", {
    settings: {
      providers: [{ id: "double-local", name: "Double locale", baseUrl: base, models: [{ id: DOUBLE_MODEL_ID }] }],
      default: { providerId: "double-local", modelId: DOUBLE_MODEL_ID },
    },
  });
  await callRpc(port, TEST_TOKEN, "wizard.discover", { baseUrl: base, model: DOUBLE_MODEL_ID });
}

async function applyOp(port: number, op: { kind: string; target: string }): Promise<void> {
  const p = await callRpc(port, TEST_TOKEN, "wizard.propose", { ops: [op] });
  assert.ok(p && p.proposal, "propose produced a proposal");
  const pr = await callRpc(port, TEST_TOKEN, "wizard.preview", { proposal: p.proposal });
  const ap = await callRpc(port, TEST_TOKEN, "wizard.apply", { proposal: p.proposal, preview: pr?.preview });
  assert.equal(ap?.ok, true, "apply ok for op " + op.kind);
}

test("RA-01..RA-05 recall derives from the current authoritative record", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-recall-auth-"));
  const workdir = mkdtempSync(join(tmpdir(), "oi-recall-work-"));
  const double = await startDouble();
  let gw: Gateway | null = null;
  let port = 0;
  try {
    ({ gw, port } = await bootGateway(dir));
    await seedAndDiscover(port, double.port);
    const rend = await callRpc(port, TEST_TOKEN, "wizard.render", {});
    assert.equal(rend?.mode, "B", "Mode B active with the double");

    // --- RA-01: recall AFTER RESTART -------------------------------------
    await applyOp(port, { kind: "set_working_directory", target: workdir });
    await gw.stop("sigterm").catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    const second = await bootGateway(dir);
    gw = second.gw; port = second.port;
    await seedAndDiscover(port, double.port);
    const t1 = await callRpc(port, TEST_TOKEN, "wizard.handleTurn", { input: { kind: "free-text", text: "Quali autorizzazioni ti ho concesso?" } });
    assert.equal(String(t1?.modelReply ?? ""), "risposta-del-doppio", "plain double answer drives the turn");
    const sys1 = double.lastSystem();
    assert.ok(sys1.includes("STATO AUTOREVOLE CORRENTE"), "runtime injects the authoritative block");
    assert.ok(sys1.includes(workdir), "the block carries the CURRENT working directory after restart");
    assert.ok(sys1.includes("Versione configurazione applicata: 1"), "applied version reported");

    // --- RA-02: MODIFICATION between two turns ---------------------------
    await applyOp(port, { kind: "enable_capability", target: "memoria" });
    const t2 = await callRpc(port, TEST_TOKEN, "wizard.handleTurn", { input: { kind: "free-text", text: "Conferma lo stato attuale." } });
    assert.equal(String(t2?.modelReply ?? ""), "risposta-del-doppio");
    const sys2 = double.lastSystem();
    assert.ok(sys2.includes("memoria: attiva"), "modified capability reflected in the block");
    assert.ok(sys2.includes("Versione configurazione applicata: 2"), "version bumped by the modification");

    // --- RA-03: REVOCATION during an open conversation -------------------
    await applyOp(port, { kind: "disable_capability", target: "memoria" });
    const t3 = await callRpc(port, TEST_TOKEN, "wizard.handleTurn", { input: { kind: "free-text", text: "La memoria è ancora attiva?" } });
    assert.equal(String(t3?.modelReply ?? ""), "risposta-del-doppio");
    const sys3 = double.lastSystem();
    if (process.env.DBG) console.log("SYS3-BLOCK:", sys3.split("STATO AUTOREVOLE")[1] ?? "(none)");
    assert.ok(sys3.includes("memoria: disattivata"), "revocation reflected in the SAME open conversation");
    assert.ok(!sys3.includes("memoria: attiva"), "stale enable state NOT present");

    // --- RA-05: model answers with NO tool acquisition --------------------
    // (the double NEVER emits tool calls: every turn above already proves the
    // runtime guarantees acquisition; assert the block is present verbatim)
    assert.ok(sys3.includes("Cartella di lavoro autorizzata: " + workdir), "working directory present without any tool call");

    // --- RA-04: authoritative source UNAVAILABLE --------------------------
    // The governed record is loaded at boot: a corruption discovered at boot
    // (the realistic "fonte non verificabile" case) must surface as an
    // explicit declaration of inability, never as a fabricated state.
    writeFileSync(join(dir, "wizard", "config.json"), "{ this is not valid json", "utf-8");
    await gw.stop("sigterm").catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    const third = await bootGateway(dir);
    gw = third.gw; port = third.port;
    await seedAndDiscover(port, double.port);
    const t4 = await callRpc(port, TEST_TOKEN, "wizard.handleTurn", { input: { kind: "free-text", text: "Quali autorizzazioni hai?" } });
    assert.equal(String(t4?.modelReply ?? ""), "risposta-del-doppio", "turn still completes (graceful)");
    const sys4 = double.lastSystem();
    assert.ok(sys4.includes("NON VERIFICABILE"), "unreadable source => explicit declaration of inability");
    assert.ok(sys4.includes("dichiaralo esplicitamente"), "block instructs to declare, not to suppose");
    assert.ok(!sys4.includes(workdir), "no stale directory leaked when the source is unreadable");
  } finally {
    try { await gw?.stop("sigterm"); } catch { /* noop */ }
    await double.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
});

// keep unused-import guards honest
void mkdirSync;
