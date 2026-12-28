// GOV03 (REV-G-001-102 §5): selectable + reversible governed Alpha profile.
//  - selectable WITHOUT manual JSON editing (CLI --governed => explicit
//    presenceGoverned opt-in), reversible (absent => baseline);
//  - intelligible indication of the mode actually active (/health "governed"
//    + one audit record at boot);
//  - missing-dependency diagnostics: governed profile with an unreachable
//    provider fails the turn EXPLICITLY (fail-closed at ACTIVE-03 /
//    provider failure), never a silent legacy fallback;
//  - no implicit privilege expansion: the profile flag only selects the
//    contextMode gate; authority/permissions are untouched.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { Gateway } from "../src/gateway.ts";

const TOKEN = "govprofile-token-0000000000000000000000000000";

const boot = async (dir: string, extra: Record<string, unknown> = {}) => {
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    ...extra,
  } as never, dir);
  await gw.start();
  const port = gw.boundPort;
  return { gw, port };
};

const health = async (port: number) => {
  const r = await fetch(`http://127.0.0.1:${port}/health`);
  return (await r.json()) as { ok: boolean; governed?: boolean };
};

test("GP01 governed profile ON => /health governed true + boot audit record", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gp01-"));
  const { gw, port } = await boot(dir, { presenceGoverned: true });
  t.after(async () => { await gw.stop(); rmSync(dir, { recursive: true, force: true }); });
  const h = await health(port);
  assert.equal(h.ok, true);
  assert.equal(h.governed, true);
  const auditPath = join(dir, "audit", "audit.jsonl");
  const lines = readFileSync(auditPath, "utf-8").split("\n").filter(Boolean);
  const mode = lines.map((l) => JSON.parse(l)).find((j) => j.event === "gateway.mode");
  assert.ok(mode, "gateway.mode audit record present");
  assert.equal(mode.meta?.mode ?? mode.data?.mode ?? mode.mode, "governed");
});

test("GP02 baseline (flag absent) => /health governed false, audit baseline", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gp02-"));
  const { gw, port } = await boot(dir);
  t.after(async () => { await gw.stop(); rmSync(dir, { recursive: true, force: true }); });
  const h = await health(port);
  assert.equal(h.governed, false);
  const lines = readFileSync(join(dir, "audit", "audit.jsonl"), "utf-8").split("\n").filter(Boolean);
  const mode = lines.map((l) => JSON.parse(l)).find((j) => j.event === "gateway.mode");
  assert.ok(mode);
  assert.equal(mode.meta?.mode ?? mode.data?.mode ?? mode.mode, "baseline");
});

test("GP03 config.json presenceGoverned (no explicit config) => governed", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gp03-"));
  mkdirSync(join(dir, "audit"), { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 0, token: TOKEN, plugins: [], presenceGoverned: true }), { mode: 0o600 });
  const { gw, port } = await boot(dir);
  t.after(async () => { await gw.stop(); rmSync(dir, { recursive: true, force: true }); });
  const h = await health(port);
  assert.equal(h.governed, true);
});

test("GP04 governed + unreachable provider => EXPLICIT failure, no silent fallback", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gp04-"));
  // dead provider: nothing listens on 9
  mkdirSync(join(dir, "audit"), { recursive: true });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({
    providers: [{ id: "dead", name: "dead", baseUrl: "http://127.0.0.1:9/v1", apiKey: "k", models: [{ id: "m1" }] }],
    default: { providerId: "dead", modelId: "m1" },
  }), { mode: 0o600 });
  const { gw, port } = await boot(dir, { presenceGoverned: true });
  t.after(async () => { await gw.stop(); rmSync(dir, { recursive: true, force: true }); });
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api?token=${TOKEN}`);
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  const events: string[] = [];
  ws.on("message", (raw) => { try { const m = JSON.parse(String(raw)); if (m.type === "event") events.push(String(m.topic)); } catch {} });
  const rpc = (method: string, params: Record<string, unknown>) => new Promise<unknown>((res, rej) => {
    const id = "r" + Math.random().toString(36).slice(2);
    const onMsg = (raw: Buffer) => {
      try {
        const m = JSON.parse(String(raw));
        if (m.type === "rpc:res" && m.id === id) { ws.off("message", onMsg); res(m.result); }
      } catch {}
    };
    ws.on("message", onMsg);
    ws.send(JSON.stringify({ type: "rpc:req", id, method, params }));
    setTimeout(() => rej(new Error("rpc timeout " + method)), 60000);
  });
  const sess = (await rpc("sessions.create", { title: "gp04", kind: "core" })) as { sessionId?: string; id?: string };
  const sessionId = String(sess.sessionId ?? sess.id ?? "");
  assert.ok(sessionId, "session created");
  const res = (await rpc("chat.send", { sessionId, message: "ciao" })) as { stopReason?: string; text?: string } | undefined;
  // give the turn a moment to terminate and broadcast its diagnostics
  await new Promise((r) => setTimeout(r, 3000));
  ws.close();
  // fail-closed: the turn must NOT report a completed success; the governed
  // path must broadcast its diagnostics (no silent legacy fallback)
  assert.notEqual(res?.stopReason, "completed");
  assert.ok(
    events.some((e) => e.startsWith("oi.") || e === "chat.oi.error"),
    "governed diagnostics broadcast: " + events.join(","),
  );
});

// --- GOV03 diagnostic summary (REV-G-001-103 §3): categories from ACTUAL
// observations only; never anticipating unverified results. ---

const rpcWs = async (port: number, token: string) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api?token=${token}`);
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  const events: string[] = [];
  ws.on("message", (raw) => { try { const m = JSON.parse(String(raw)); if (m.type === "event") events.push(String(m.topic)); } catch {} });
  const rpc = (method: string, params: Record<string, unknown>) => new Promise<unknown>((res, rej) => {
    const id = "r" + Math.random().toString(36).slice(2);
    const onMsg = (raw: Buffer) => { try { const m = JSON.parse(String(raw)); if (m.type === "rpc:res" && m.id === id) { ws.off("message", onMsg); res(m.result); } } catch {} };
    ws.on("message", onMsg);
    ws.send(JSON.stringify({ type: "rpc:req", id, method, params }));
    setTimeout(() => rej(new Error("rpc timeout " + method)), 60000);
  });
  return { ws, rpc, events };
};

test("GP05 baseline summary => profileSelected false, durability not composed", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gp05-"));
  const { gw, port } = await boot(dir);
  t.after(async () => { await gw.stop(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sum = (await rpc("gateway.modeSummary", {})) as Record<string, unknown>;
  assert.equal(sum.profileSelected, false);
  assert.equal(sum.durabilityAvailable, "non composta (baseline)");
  assert.equal(sum.accountingAvailable, "non osservato in questa sessione");
});

test("GP06 governed + dead provider => summary reflects ACTUAL observations", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gp06-"));
  mkdirSync(join(dir, "audit"), { recursive: true });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({
    providers: [{ id: "dead", name: "dead", baseUrl: "http://127.0.0.1:9/v1", apiKey: "k", models: [{ id: "m1" }] }],
    default: { providerId: "dead", modelId: "m1" },
  }), { mode: 0o600 });
  const { gw, port } = await boot(dir, { presenceGoverned: true });
  t.after(async () => { await gw.stop(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc, events } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gp06", kind: "core" })) as { id?: string };
  const sid = String(sess.id ?? "");
  await rpc("chat.send", { sessionId: sid, message: "ciao" });
  await new Promise((r) => setTimeout(r, 3000));
  const sum = (await rpc("gateway.modeSummary", {})) as Record<string, unknown>;
  assert.equal(sum.profileSelected, true);
  // the governed path ran and failed EXPLICITLY => observations exist
  assert.notEqual(sum.authoritativeContextCompilable, "non osservato in questa sessione",
    "authoritative compilability observed: " + JSON.stringify(sum));
  assert.ok(events.some((e) => e.startsWith("oi.") || e === "chat.oi.error"), "events: " + events.join(","));
});

test("GP07 governed without turns => categories declared non-observed (no anticipation)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gp07-"));
  const { gw, port } = await boot(dir, { presenceGoverned: true });
  t.after(async () => { await gw.stop(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sum = (await rpc("gateway.modeSummary", {})) as Record<string, unknown>;
  assert.equal(sum.profileSelected, true);
  assert.equal(sum.accountingAvailable, "non osservato in questa sessione");
  assert.equal(sum.authoritativeContextCompilable, "non osservato in questa sessione");
  assert.equal(sum.operatorAuthorityAvailable, "non osservato in questa sessione");
  assert.equal(sum.governedDispatchOperational, "non osservato in questa sessione");
});
