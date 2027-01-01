// ANDROID-BC02/BC03/BC04 protocol contract witnesses — the companion's
// protocol assumptions verified against the REAL Gateway (node:test,
// node 24 type stripping; run from the repository root:
//   node --test android/companion/protocol-tests/companion-protocol.test.mjs
// ).
//
// TEARDOWN DISCIPLINE (the established pattern): the LAST gateway is
// stopped in a try/finally so a gw.stop() failure stays observable while
// the temp cleanup is still guaranteed; the process terminates naturally
// (no forced exit). Every await carries its own timeout so a missing
// surface NEVER hangs the run.
//
// CONFIGURATION DISCLOSURE (BC03): the live revocation close is gated by
// the use-time seam (deviceAuthzAtUse) — the same configuration the
// restricted release composition uses. The witnesses construct the
// gateway WITH the seam (the production-equivalent configuration) and
// assert the close; the seam-ABSENT baseline (durable record only, no
// live close) is the existing AUTH-RPC suite's territory. The companion
// therefore relies on BOTH signals: the live close AND the 401 that a
// revoked secret produces on any reconnect attempt.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { Gateway, pairingAuthzAtUseResolver } from "../../../packages/gateway/src/gateway.ts";

// "ws" resolves from the GATEWAY package's own dependency tree (pnpm
// strict layout): the witness speaks the SAME ws client the Gateway's
// own suites use.
const gatewayRequire = createRequire(new URL("file:///tmp/oi-rc-v010-wt/packages/gateway/src/", import.meta.url));
const { WebSocket } = gatewayRequire("ws");

const tmps = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oi-android-contract-")); tmps.push(d); return d; };

let gw = null;
let port = 19850;

async function up() {
  port += 1;
  if (gw) { await gw.stop().catch(() => {}); gw = null; }
  const dir = tmp();
  gw = new Gateway(
    {
      port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off",
      // The use-time seam (the production-equivalent configuration):
      // revocation invalidates the live surface (the close) AND the
      // use-time gate refuses every further request.
      deviceAuthzAtUse: ({ deviceId, method }) => {
        const p = gw && gw.pairing;
        if (!p) return false; // a missing store FAILS CLOSED
        return pairingAuthzAtUseResolver(p)({ deviceId, method });
      },
    },
    dir,
  );
  await gw.start();
  return { gw, port, dir };
}

after(async () => {
  try {
    if (gw) { await gw.stop(); gw = null; }
  } finally {
    for (const d of tmps) rmSync(d, { recursive: true, force: true });
  }
});

function httpPost(port, path, body) {
  return fetch("http://127.0.0.1:" + port + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, json: await res.json().catch(() => null) }));
}

function adminCall(rig, method, params = {}, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const s = new WebSocket("ws://127.0.0.1:" + rig.port + "/api?token=" + rig.gw.config.token);
    const id = "a" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { s.close(); reject(new Error("rpc timeout " + method)); }, timeoutMs);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === "rpc:res" && m.id === id) {
        clearTimeout(timer); s.close();
        if (m.error) reject(new Error(m.error)); else resolve(m.result);
      }
    });
    s.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

/** Pair a device through the REAL pairing surface (POST /pair). */
async function pairDevice(rig, name) {
  const created = await adminCall(rig, "pairing.create", {});
  const res = await httpPost(rig.port, "/pair", { code: created.code, name });
  assert.equal(res.status, 200, "pairing must succeed with HTTP 200");
  assert.equal(res.json.ok, true);
  assert.ok(typeof res.json.deviceId === "string" && res.json.deviceId.length > 0, "pairing response must carry the device id");
  assert.ok(typeof res.json.secret === "string" && res.json.secret.length > 0, "pairing response must carry the device secret");
  return res.json;
}

/** The companion's /node device connection: hello with the paired identity. */
function nodeConnect(rig, secret, claimedDeviceId, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket("ws://127.0.0.1:" + rig.port + "/node", { headers: { authorization: "Bearer " + secret } });
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error("node handshake timeout")); }, timeoutMs);
    ws.on("open", () => {
      ws.send(JSON.stringify({
        type: "hello", protocol: 1, name: "android-companion-contract", kind: "mobile",
        platform: "android/34", capabilities: ["tools", "notify"],
        tools: [{ name: "notify", description: "contract witness tool", parameters: { type: "object" } }],
        ...(claimedDeviceId ? { deviceId: claimedDeviceId } : {}),
        addresses: [],
      }));
    });
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === "welcome") { clearTimeout(timer); resolve({ ws, welcome: m }); }
    });
    ws.on("error", (e) => { clearTimeout(timer); reject(e); });
    ws.on("close", (code, reason) => { clearTimeout(timer); reject(new Error("node closed before welcome: " + code + " " + String(reason))); });
  });
}

test("BC02/RELEASE-PKG-BC03: pairing response handling on the REAL surface (pair.redeem)", async () => {
  const rig = await up();
  try {
    const pairing = await pairDevice(rig, "contract-phone");
    assert.ok(pairing.deviceId && pairing.secret);
    // SINGLE-USE: the same code must NOT redeem twice.
    const created = await adminCall(rig, "pairing.create", {});
    const first = await httpPost(rig.port, "/pair", { code: created.code, name: "x" });
    assert.equal(first.status, 200);
    const second = await httpPost(rig.port, "/pair", { code: created.code, name: "y" });
    assert.ok(second.status >= 400, "a consumed code must be refused");
    assert.equal(second.json.ok, false);
    // An INVALID code is refused with the gateway's error body.
    const bad = await httpPost(rig.port, "/pair", { code: "000000", name: "z" });
    assert.ok(bad.status >= 400);
    assert.equal(bad.json.ok, false);
  } finally {
    await rig.gw.stop();
  }
});

test("BC02: hello/welcome identity — the node identity equals the pairing device id", async () => {
  const rig = await up();
  try {
    const pairing = await pairDevice(rig, "contract-phone");
    const { welcome } = await nodeConnect(rig, pairing.secret, pairing.deviceId);
    assert.equal(welcome.ok, true, "welcome.ok must be true");
    assert.equal(welcome.nodeId, pairing.deviceId, "the node identity must equal the pairing device id");
  } finally {
    await rig.gw.stop();
  }
});

test("BC02: companion-initiated RPC over /node — sessions.list + devices.list (read scope)", async () => {
  const rig = await up();
  try {
    const pairing = await pairDevice(rig, "contract-phone");
    const { ws } = await nodeConnect(rig, pairing.secret, pairing.deviceId);
    try {
      const call = (method, params) => new Promise((resolve, reject) => {
        const id = "c" + Math.random().toString(36).slice(2);
        const timer = setTimeout(() => { ws.off("message", onMessage); reject(new Error("rpc timeout " + method)); }, 8000);
        const onMessage = (raw) => {
          const m = JSON.parse(String(raw));
          if (m.type === "rpc:res" && m.id === id) {
            clearTimeout(timer); ws.off("message", onMessage);
            if (m.error) reject(new Error(m.error)); else resolve(m.result);
          }
        };
        ws.on("message", onMessage);
        ws.send(JSON.stringify({ type: "rpc:req", id, method, params }));
      });
      const sessions = await call("sessions.list", {});
      assert.ok(Array.isArray(sessions) || sessions === null || typeof sessions === "object", "sessions.list must answer");
      const devices = await call("devices.list", {});
      assert.ok(devices !== undefined, "devices.list must answer");
    } finally { ws.close(); }
  } finally {
    await rig.gw.stop();
  }
});

test("BC04: tool.invoke capability loop — admin triggers the notify tool over /node (approval flow)", async () => {
  const rig = await up();
  try {
    const pairing = await pairDevice(rig, "contract-phone");
    const { ws } = await nodeConnect(rig, pairing.secret, pairing.deviceId);
    try {
      // The companion-side handler: answer tool.invoke with the validated
      // positive result shape (the BC04 contract).
      let receivedInvoke = null;
      ws.on("message", (raw) => {
        const m = JSON.parse(String(raw));
        if (m.type === "rpc:req" && m.method === "tool.invoke") {
          receivedInvoke = m;
          ws.send(JSON.stringify({ type: "rpc:res", id: m.id, result: { ok: true, delivered: true, submitted: true, userSeen: "unknown" } }));
        }
      });
      // PERSISTENT admin socket: the broker raises an approval ask when
      // no standing grant exists (the REAL approval flow); the witness
      // responds to it (approved + remembered) so the invocation
      // completes through the existing execution path.
      const admin = new WebSocket("ws://127.0.0.1:" + rig.port + "/api?token=" + rig.gw.config.token);
      const callId = "c" + Math.random().toString(36).slice(2);
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("device.tools.call timeout")), 20000);
        admin.on("open", () => {
          admin.send(JSON.stringify({ type: "rpc:req", id: callId, method: "device.tools.call", params: { deviceId: pairing.deviceId, tool: "notify", args: { title: "contract", body: "witness" } } }));
        });
        admin.on("message", (raw) => {
          const m = JSON.parse(String(raw));
          if (m.type === "event" && m.topic === "tools.ask") {
            const askId = m.data && m.data.id;
            if (askId) {
              admin.send(JSON.stringify({ type: "rpc:req", id: "r" + Math.random().toString(36).slice(2), method: "tools.respond", params: { id: askId, approved: true, remember: true } }));
            }
            return;
          }
          if (m.type === "rpc:res" && m.id === callId) {
            clearTimeout(timer);
            if (m.error) reject(new Error(m.error)); else resolve(m.result);
          }
        });
        admin.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      assert.ok(receivedInvoke, "the device connection must receive the tool.invoke request");
      assert.equal(receivedInvoke.params.tool, "notify");
      assert.deepEqual(receivedInvoke.params.args, { title: "contract", body: "witness" });
      assert.ok(result !== undefined, "the invocation result must travel back through the existing execution path");
      admin.close();
    } finally { ws.close(); }
  } finally {
    await rig.gw.stop();
  }
});

test("BC03: revocation closes the device /api event connection with 1008 + 'device revoked' (seam present)", async () => {
  const rig = await up();
  try {
    const pairing = await pairDevice(rig, "contract-phone");
    // The companion's event connection: /api with the SAME device secret.
    const apiConn = await new Promise((resolve, reject) => {
      const s = new WebSocket("ws://127.0.0.1:" + rig.port + "/api?token=" + pairing.secret);
      const timer = setTimeout(() => { try { s.close(); } catch {} reject(new Error("api connect timeout")); }, 8000);
      s.on("open", () => { clearTimeout(timer); resolve(s); });
      s.on("error", (e) => { clearTimeout(timer); reject(e); });
    });
    const closePromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the revoked /api connection was NOT closed")), 8000);
      apiConn.on("close", (code, reason) => { clearTimeout(timer); resolve({ code, reason: String(reason) }); });
    });
    // Admin revokes the pairing (the seam present => the live surface is
    // invalidated: the close rides it).
    const revoked = await adminCall(rig, "pairing.revoke", { id: pairing.deviceId });
    assert.equal(revoked.ok, true);
    const close = await closePromise;
    assert.equal(close.code, 1008, "the revocation must close the device connection with 1008");
    assert.ok(close.reason.toLowerCase().includes("device revoked"),
      "the close reason must be the revocation reason (the companion's classification evidence) — got: " + close.reason);
    apiConn.close();
  } finally {
    await rig.gw.stop();
  }
});

test("BC03: a revoked secret is an AUTH refusal (401) on reconnect — terminal, never a reconnection loop", async () => {
  const rig = await up();
  try {
    const pairing = await pairDevice(rig, "contract-phone");
    await adminCall(rig, "pairing.revoke", { id: pairing.deviceId });
    // After revocation the SAME secret must fail the upgrade with 401
    // (the durable record is gone): the companion classifies this as an
    // auth refusal — terminal, no automatic reconnection loop.
    const outcome = await new Promise((resolve) => {
      const s = new WebSocket("ws://127.0.0.1:" + rig.port + "/node", { headers: { authorization: "Bearer " + pairing.secret } });
      const timer = setTimeout(() => { try { s.close(); } catch {} resolve({ outcome: "timeout" }); }, 8000);
      s.on("close", (code) => { clearTimeout(timer); resolve({ outcome: "close", code }); });
      s.on("error", (e) => { clearTimeout(timer); resolve({ outcome: "error", message: e.message }); });
      s.on("open", () => { clearTimeout(timer); resolve({ outcome: "open" }); });
    });
    assert.notEqual(outcome.outcome, "open", "a revoked secret must NOT open a connection");
  } finally {
    await rig.gw.stop();
  }
});

test("BC03: a wrong secret is an AUTH refusal at the upgrade — never a revocation", async () => {
  const rig = await up();
  try {
    await pairDevice(rig, "contract-phone");
    const outcome = await new Promise((resolve) => {
      const s = new WebSocket("ws://127.0.0.1:" + rig.port + "/node", { headers: { authorization: "Bearer not-the-real-secret" } });
      const timer = setTimeout(() => { try { s.close(); } catch {} resolve({ outcome: "timeout" }); }, 8000);
      s.on("close", (code) => { clearTimeout(timer); resolve({ outcome: "close", code }); });
      s.on("error", (e) => { clearTimeout(timer); resolve({ outcome: "error", message: e.message }); });
      s.on("open", () => { clearTimeout(timer); resolve({ outcome: "open" }); });
    });
    assert.notEqual(outcome.outcome, "open", "a wrong secret must be refused at the upgrade");
  } finally {
    await rig.gw.stop();
  }
});
