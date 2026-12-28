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
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { createServer } from "node:http";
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

// ============================================================================
// GOV-DIAG-01 (REV-G-001-105 §3, P1): witnesses GD-T1..GD-T6 — le quattro
// discrepanze del riepilogo diagnostico gateway.modeSummary (#observeGovernedTopic
// / #govObs) corrette contro le shape REALI dei broadcast + osservazioni
// PER-SESSIONE con scope temporale ESPPLICITO.
// STUB provider LOCALE (node:http su 127.0.0.1, porta dynamic): NESSUNA
// inferenza contro il provider reale; NESSUNA nuova dipendenza. Il device
// "local" REALE (plugins/device-local) è caricato per consentire i dispatch
// write_file/exec dei witness.
// ============================================================================

const STUB_MODEL = "stub-model";
const STUB_WINDOW = 131072;

// Il device "local" REALE (plugins/device-local): registratoda setup() del
// plugin durante gw.start() => AVANNOTATO dallo scope guard (WC16). Riferito
// come file URL (relativo a QUESTO file) => nessun hard-coding di path.
const DEVICE_LOCAL_PLUGIN = new URL("../../../plugins/device-local/src/index.ts", import.meta.url).href;

type StubReply =
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; args: Record<string, unknown> }
  | { kind: "fail" };

/** STUB provider locale (node:http — NESSUNA dipendenza esterna):
 *  - GET  /v1/models           => {data:[{id:"stub-model", max_model_len}]}
 *  - POST /tokenize             => {count: n} (n plausibile: len/4)
 *  - POST /v1/chat/completions  => risposta OpenAI-compatible (SSE quando
 *    stream:true) CONTROLLABILE per caso: la coda `replies` scorre a ogni
 *    chiamata di inferenza; l'ultima elemento si ripete; {kind:"fail"} =>
 *    HTTP 500 (l'inferenza FALLISCE => chat.oi.error nel loop). */
const startStubProvider = async (replies: StubReply[], opts: { failDelayMs?: number } = {}) => {
  let completions = 0;
  let tokenizeCalls = 0;
  let modelsCalls = 0;
  const server = createServer((req, res) => {
    const url = String(req.url ?? "").split("?")[0];
    if (req.method === "GET" && (url === "/v1/models" || url === "/models")) {
      modelsCalls += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: STUB_MODEL, object: "model", max_model_len: STUB_WINDOW }] }));
      return;
    }
    if (req.method === "POST" && url === "/tokenize") {
      let body = "";
      req.on("data", (c) => { body += String(c); });
      req.on("end", () => {
        tokenizeCalls += 1;
        let count = 1;
        try {
          const parsed = JSON.parse(body) as { messages?: Array<{ content?: unknown }> };
          const text = (parsed.messages ?? []).map((m) => String(m.content ?? "")).join("");
          count = Math.max(1, Math.ceil(text.length / 4));
        } catch { count = 1; }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ count }));
      });
      return;
    }
    if (req.method === "POST" && (url === "/v1/chat/completions" || url === "/chat/completions")) {
      let body = "";
      req.on("data", (c) => { body += String(c); });
      req.on("end", () => {
        const idx = completions;
        completions += 1;
        const reply: StubReply = replies[idx] ?? replies[replies.length - 1] ?? { kind: "text", text: "stub-ok" };
        const send = () => {
          if (reply.kind === "fail") {
            res.writeHead(500, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "stub provider failure (witness GD-T5/GD-T6)" } }));
            return;
          }
          let parsed: { stream?: boolean } = {};
          try { parsed = JSON.parse(body); } catch { /* non-stream fallback */ }
          const message = reply.kind === "tool"
            ? {
                role: "assistant",
                content: null,
                tool_calls: [{
                  index: 0,
                  id: "call_stub_" + String(idx),
                  type: "function",
                  function: { name: reply.name, arguments: JSON.stringify(reply.args ?? {}) },
                }],
              }
            : { role: "assistant", content: reply.kind === "text" ? reply.text : "stub-ok" };
          if (parsed.stream === true) {
            res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
            res.write("data: " + JSON.stringify({ choices: [{ index: 0, delta: message, finish_reason: null }] }) + "\n\n");
            res.end("data: [DONE]\n\n");
          } else {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ id: "chatcmpl-stub", object: "chat.completion", choices: [{ index: 0, message, finish_reason: "stop" }] }));
          }
        };
        if (reply.kind === "fail" && (opts.failDelayMs ?? 0) > 0) setTimeout(send, opts.failDelayMs);
        else send();
      });
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "stub: unknown endpoint " + url }));
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    port,
    baseUrl: "http://127.0.0.1:" + String(port) + "/v1",
    stats: () => ({ completions, tokenizeCalls, modelsCalls }),
    close: async () => { await new Promise<void>((r) => server.close(() => r())); },
  };
};

/** settings.json del dataDir isolate => punta allo STUB locale. workspaceDir
 *  (presente/assente) pilota lo scope guard (perimetro di lavoro WC16). */
const writeStubSettings = (dir: string, baseUrl: string, workspaceDir?: string) => {
  mkdirSync(join(dir, "audit"), { recursive: true });
  const settings: Record<string, unknown> = {
    providers: [{
      id: "stub",
      name: "stub-local",
      baseUrl,
      apiKey: "stub-key",
      models: [{ id: STUB_MODEL, extra: { contextWindow: STUB_WINDOW } }],
    }],
    default: { providerId: "stub", modelId: STUB_MODEL },
    ...(workspaceDir !== undefined ? { workspaceDir } : {}),
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings), { mode: 0o600 });
};

/** Gateway GOVERNED (presenceGoverned: true) + stub provider locale + device
 *  "local" REALE (plugins/device-local). */
const bootGovernedStub = async (dir: string, replies: StubReply[], opts: { workspaceDir?: string; failDelayMs?: number } = {}) => {
  const stub = await startStubProvider(replies, { failDelayMs: opts.failDelayMs });
  writeStubSettings(dir, stub.baseUrl, opts.workspaceDir);
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [DEVICE_LOCAL_PLUGIN], tls: "off", overlay: "off", token: TOKEN, presenceGoverned: true,
  } as never, dir);
  await gw.start();
  return { gw, stub, port: gw.boundPort };
};

const modeSummary = async (rpc: (method: string, params: Record<string, unknown>) => Promise<unknown>, params: Record<string, unknown> = {}) =>
  (await rpc("gateway.modeSummary", params)) as Record<string, any>;

const NONOBS = "non osservato in questa sessione";

test("GD-T1 accounting reale disponibile e validazione finale esatta (stub provider locale)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt1-"));
  // Il turno 1 scalda la cache per-identità (il secondo passaggio limitato è
  // BOUNDED: con il catalogo locale completo le unità di compile eccedono il
  // cap => il turno 1 degrada ESPPLICITAMENTE). Il turno 2 osserva
  // l'accuratezza REALE "exact" (dopo prepass completo) + validazione finale.
  const { gw, stub, port } = await bootGovernedStub(dir, [{ kind: "text", text: "risposta stub" }]);
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gdt1", kind: "core" })) as { sessionId?: string; id?: string };
  const sid = String(sess.sessionId ?? sess.id ?? "");
  assert.ok(sid, "session created");
  await rpc("chat.send", { sessionId: sid, message: "ciao" });
  await rpc("chat.send", { sessionId: sid, message: "conferma" });
  const sum = await modeSummary(rpc, { sessionId: sid });
  assert.equal(sum.profileSelected, true);
  const acc = String(sum.accountingAvailable);
  assert.ok(acc.includes("accuratezza: exact"), "accuratezza reale osservata (exact dopo prepass completo): " + acc);
  assert.ok(acc.includes("validazione finale: exact"), "validazione finale esatta osservata: " + acc);
  assert.equal(sum.authoritativeContextCompilable, true, "authoritativeContextCompilable osservato true: " + JSON.stringify(sum));
  // GD04: scope temporale ESPPLICITO della sessione.
  assert.equal(sum.scope?.sessionId, sid);
  assert.equal(sum.scope?.mode, "sessione_specificata");
  assert.ok(typeof sum.scope?.observedAt === "number");
  assert.ok(typeof sum.scope?.firstObservedAt === "number");
  assert.equal(sum.scope?.lastObservedAt, sum.scope?.observedAt);
});

test("GD-T2 turno conversazionale SENZA strumenti => governedDispatchOperational non osservato", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt2-"));
  const { gw, stub, port } = await bootGovernedStub(dir, [{ kind: "text", text: "solo conversazione" }]);
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gdt2", kind: "core" })) as { sessionId?: string; id?: string };
  const sid = String(sess.sessionId ?? sess.id ?? "");
  assert.ok(sid, "session created");
  // due turni conversazionali (NESSUNO con strumenti): la categoria dispatch
  // DEVE restare "non osservato" (GD02: nessun broadcast generico la alimenta).
  await rpc("chat.send", { sessionId: sid, message: "ciao" });
  await rpc("chat.send", { sessionId: sid, message: "ancora" });
  const sum = await modeSummary(rpc, { sessionId: sid });
  // il percorso governato È realmente avvenuto (l'accounting è osservato) =>
  // la categoria dispatch "non osservato" è una NON-OSSERVAZIONE REALE, non
  // un gateway morto.
  assert.notEqual(sum.accountingAvailable, NONOBS, "il percorso governato ha prodotto osservazioni: " + JSON.stringify(sum));
  assert.equal(sum.governedDispatchOperational, NONOBS, "nessun evento/decisione di dispatch => non osservato: " + JSON.stringify(sum));
  assert.equal(sum.operatorAuthorityAvailable, NONOBS, "nessuna negazione => non osservato: " + JSON.stringify(sum));
});

test("GD-T3 dispatch autorizzato ed eseguito realmente (stub tool_call write_file)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt3-"));
  const outPath = join(dir, "gdt3-output.txt");
  const { gw, stub, port } = await bootGovernedStub(dir, [
    // turno 1: scalda la cache per-identità (non consuma /chat/completions).
    { kind: "tool", name: "write_file", args: { path: outPath, content: "gov-diag-01" } }, // turno 2: tool_call
    { kind: "text", text: "fatto" }, // turno 2: risposta finale dopo il risultato del tool
    { kind: "text", text: "fallback" },
  ]);
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gdt3", kind: "core" })) as { sessionId?: string; id?: string };
  const sid = String(sess.sessionId ?? sess.id ?? "");
  assert.ok(sid, "session created");
  await rpc("chat.send", { sessionId: sid, message: "ciao" });
  await rpc("chat.send", { sessionId: sid, message: "scrivi il file di output" });
  const sum = await modeSummary(rpc, { sessionId: sid });
  const disp = String(sum.governedDispatchOperational);
  assert.ok(disp.includes("allowed"), "dispatch osservato con decisione allowed: " + disp);
  assert.ok(disp.includes("write_file"), "decisione riferita al tool reale: " + disp);
  // ESECUZIONE REALE: il file è stato davvero scritto dal dispatch.
  assert.equal(readFileSync(outPath, "utf-8"), "gov-diag-01", "write_file eseguito realmente");
});

test("GD-T4a negazione PER AUTORITÀ osservata (operazione fuori policy del principal)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt4a-"));
  const { gw, stub, port } = await bootGovernedStub(dir, [
    // turno 1: cache scaldata. share_file NON è nella policy/ceiling del
    // principal (ADMIN_LOCAL_OPS) => negazione del gate con reason REALE
    // (EXEC-F03) => attributable ALL'AUTORITÀ.
    { kind: "tool", name: "share_file", args: { path: join(dir, "x.txt"), title: "t" } },
    { kind: "text", text: "capito" },
    { kind: "text", text: "fallback" },
  ]);
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gdt4a", kind: "core" })) as { sessionId?: string; id?: string };
  const sid = String(sess.sessionId ?? sess.id ?? "");
  assert.ok(sid, "session created");
  await rpc("chat.send", { sessionId: sid, message: "ciao" });
  await rpc("chat.send", { sessionId: sid, message: " Condividi il file" });
  const sum = await modeSummary(rpc, { sessionId: sid });
  const auth = String(sum.operatorAuthorityAvailable);
  assert.ok(auth.includes("negazione-per-autorità"), "negazione-per-autorità osservata: " + auth);
  assert.ok(auth.includes("EXEC-F03") || auth.includes("policy ceiling"), "reason REALE del gate (ceiling del principal): " + auth);
  assert.ok(auth.includes("share_file"), "negazione riferita all'operazione reale: " + auth);
  const disp = String(sum.governedDispatchOperational);
  assert.ok(disp.includes("denied") || disp.includes("NEGATO"), "dispatch negato osservato: " + disp);
  assert.ok(disp.includes("share_file"), "negazione riferita al tool: " + disp);
});

test("GD-T4b negazione per SCOPE/PERIMETRO (workspaceDir attivo) => non attribuibile all'autorità", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt4b-"));
  const perimeter = join(dir, "perimetro");
  mkdirSync(perimeter, { recursive: true });
  // Scope ATTIVO (workspaceDir): l'exec è REFUSED dal perimetro di lavoro
  // (reason di scope, NON di autorità) => la categoria autorità resta
  // "non osservato" con la negazione-per-scope dichiarata distinta.
  const { gw, stub, port } = await bootGovernedStub(dir, [
    { kind: "tool", name: "exec", args: { command: "echo gov-diag" } },
    { kind: "text", text: "capito" },
    { kind: "text", text: "fallback" },
  ], { workspaceDir: perimeter });
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gdt4b", kind: "core" })) as { sessionId?: string; id?: string };
  const sid = String(sess.sessionId ?? sess.id ?? "");
  assert.ok(sid, "session created");
  await rpc("chat.send", { sessionId: sid, message: "ciao" });
  await rpc("chat.send", { sessionId: sid, message: "esegui echo" });
  const sum = await modeSummary(rpc, { sessionId: sid });
  const auth = String(sum.operatorAuthorityAvailable);
  // Il perimetro NON è un'osservazione di autorità: la categoria resta
  // dichiarata non osservata, con la negazione (scope/perimetro) distinta.
  assert.ok(!auth.includes("negazione-per-autorità"), "la negazione per perimetro NON alimenta la categoria autorità: " + auth);
  assert.ok(auth.includes(NONOBS), "categoria autorità non osservata: " + auth);
  // La negazione È osservata (decisione dispatch) ma dichiarata NON
  // attribuibile all'autorità (scope/perimetro o errore di esecuzione).
  assert.ok(auth.includes("NON attribuibile all'autorità"), "negazione dichiarata non-autority (scope/perimetro): " + auth);
});

test("GD-T5 errore seguito da recupero positivo nella stessa sessione (scope temporale)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt5-"));
  // La prima /chat/completions FALLISCE (HTTP 500 => chat.oi.error nel loop);
  // la successiva RIUSCISCE => recupero positivo nella STESSA sessione.
  const { gw, stub, port } = await bootGovernedStub(
    dir,
    [{ kind: "fail" }, { kind: "text", text: "recupero" }, { kind: "text", text: "fallback" }],
    { failDelayMs: 60 }, // separa temporaneamente le osservazioni (ms distinte)
  );
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gdt5", kind: "core" })) as { sessionId?: string; id?: string };
  const sid = String(sess.sessionId ?? sess.id ?? "");
  assert.ok(sid, "session created");
  // turni: il primo scalda la cache; uno di essi FALLISCE l'inferenza
  // (chat.oi.error); uno successivo RECUPERA (osservazioni positive dopo
  // l'errore).
  await rpc("chat.send", { sessionId: sid, message: "ciao" });
  await rpc("chat.send", { sessionId: sid, message: "ancora" });
  const sumMid = await modeSummary(rpc, { sessionId: sid });
  assert.ok(sumMid.lastError !== null && typeof sumMid.lastError?.message === "string", "errore osservato nella sessione: " + JSON.stringify(sumMid));
  await rpc("chat.send", { sessionId: sid, message: "ancora ancora" });
  const sum = await modeSummary(rpc, { sessionId: sid });
  assert.ok(sum.lastError !== null, "l'errore della sessione resta osservato: " + JSON.stringify(sum));
  assert.equal(sum.recoveryObservedAfterError, true, "recupero osservato DOPO l'errore: " + JSON.stringify(sum));
  // Scope temporale ESPPLICITO: first/last diversi, observedAt = ultimo.
  const scope = sum.scope as Record<string, any>;
  assert.equal(scope.sessionId, sid);
  assert.ok(typeof scope.firstObservedAt === "number" && typeof scope.lastObservedAt === "number");
  assert.ok(scope.lastObservedAt > scope.firstObservedAt, "firstObservedAt/lastObservedAt diversi: " + JSON.stringify(scope));
  assert.equal(scope.observedAt, scope.lastObservedAt, "observedAt = ultima osservazione");
  assert.ok(sum.lastError.observedAt <= scope.lastObservedAt);
});

test("GD-T6 due sessioni indipendenti senza contaminazione (scope dichiarato)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt6-"));
  // Sessione A: la prima /chat/completions FALLISCE => errore in A.
  // Sessione B: turno pulito => NESSUN errore in B.
  const { gw, stub, port } = await bootGovernedStub(dir, [
    { kind: "fail" }, // inferenza #1 (sessione A) => errore
    { kind: "text", text: "pulita" }, // inferenza #2 (sessione B) => pulita
    { kind: "text", text: "fallback" },
  ]);
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sa = (await rpc("sessions.create", { title: "gdt6a", kind: "core" })) as { sessionId?: string; id?: string };
  const sidA = String(sa.sessionId ?? sa.id ?? "");
  const sb = (await rpc("sessions.create", { title: "gdt6b", kind: "core" })) as { sessionId?: string; id?: string };
  const sidB = String(sb.sessionId ?? sb.id ?? "");
  assert.ok(sidA && sidB, "due sessioni create");
  // A: due turni (uno fallisce l'inferenza => errore). B: un turno pulito.
  await rpc("chat.send", { sessionId: sidA, message: "ciao" });
  await rpc("chat.send", { sessionId: sidA, message: "ancora" });
  await rpc("chat.send", { sessionId: sidB, message: "ciao" });
  // Sessione B: NESSUNA contaminazione dall'errore di A.
  const sumB = await modeSummary(rpc, { sessionId: sidB });
  assert.equal(sumB.lastError, null, "B non mostra l'errore di A: " + JSON.stringify(sumB));
  assert.equal(sumB.recoveryObservedAfterError, false, "B non ha errore => nessun recupero da dichiarare: " + JSON.stringify(sumB));
  assert.equal(sumB.scope?.sessionId, sidB);
  assert.equal(sumB.scope?.mode, "sessione_specificata");
  // Sessione A: il proprio errore È osservato (isolamento = per sessione).
  const sumA = await modeSummary(rpc, { sessionId: sidA });
  assert.ok(sumA.lastError !== null, "A mostra il proprio errore: " + JSON.stringify(sumA));
  // Senza sessionId => la sessione PIÙ RECENTE (B) + scope dichiarato +
  // numero di sessioni osservate (2).
  const sumAuto = await modeSummary(rpc, {});
  assert.equal(sumAuto.scope?.mode, "sessione_più_recente");
  assert.equal(sumAuto.scope?.sessionId, sidB);
  assert.equal(sumAuto.scope?.sessionsObserved, 2, "numero di sessioni osservate: " + JSON.stringify(sumAuto.scope));
  assert.equal(sumAuto.lastError, null, "la sessione più recente (B) non porta l'errore di A: " + JSON.stringify(sumAuto));
});

// ============================================================================
// REV-G-001-106 P2 — witness GD-T7: operatorAuthorityAvailable con decisione
// POSITIVA osservata. Il callback toolDispatchAudit (gia cablato per GD02)
// registra una decisione "allowed" in modalita governata => osservazione
// positiva Autorita (la rivalutazione Autorita e' stata SUPERATA per
// quell'operazione con contesto governato). Rendering:
//  - osservata positiva  => "decisione positiva osservata (gate allowed con
//    contesto governato)";
//  - osservata negazione-per-Autorita => come prima (invariato);
//  - nessuna osservazione => "non osservato in questa sessione" (l'assenza
//    di negazioni RESTA insufficiente: mai anticipazione).
// ============================================================================

test("GD-T7a turno governato con dispatch allowed => decisione positiva Autorita osservata", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt7a-"));
  const outPath = join(dir, "gdt7-output.txt");
  const { gw, stub, port } = await bootGovernedStub(dir, [
    // turno 1: scalda la cache per-identita.
    { kind: "text", text: "risposta stub" },
    // turno 2: tool_call write_file => dispatch ALLOWED (gate governato).
    { kind: "tool", name: "write_file", args: { path: outPath, content: "gov-rev-g-001-106" } },
    // turno 3 (loop): risposta finale dopo il risultato del tool.
    { kind: "text", text: "fatto" },
    { kind: "text", text: "fallback" },
  ]);
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gdt7a", kind: "core" })) as { sessionId?: string; id?: string };
  const sid = String(sess.sessionId ?? sess.id ?? "");
  assert.ok(sid, "session created");
  await rpc("chat.send", { sessionId: sid, message: "ciao" });
  await rpc("chat.send", { sessionId: sid, message: "scrivi il file di output" });
  const sum = await modeSummary(rpc, { sessionId: sid });
  const auth = String(sum.operatorAuthorityAvailable);
  // La decisione POSITIVA del gate (allowed) con contesto governato e'
  // osservata: la rivalutazione Autorita e' stata SUPERATA.
  assert.ok(auth.includes("decisione positiva osservata"), "decisione positiva osservata: " + auth);
  assert.ok(auth.includes("gate allowed con contesto governato"), "testo canonico della categoria: " + auth);
  // Il dispatch È realmente avvenuto (esecuzione reale del write_file).
  assert.equal(readFileSync(outPath, "utf-8"), "gov-rev-g-001-106", "write_file eseguito realmente");
  // La categoria dispatch resta distinta e coerente (decisione allowed).
  const disp = String(sum.governedDispatchOperational);
  assert.ok(disp.includes("allowed"), "dispatch allowed osservato: " + disp);
});

test("GD-T7b variante SENZA turni => categoria Autorita non osservata (l'assenza di negazioni resta insufficiente)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt7b-"));
  const { gw, stub, port } = await bootGovernedStub(dir, [{ kind: "text", text: "risposta stub" }]);
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  // NESSUN turno: nessuna osservazione => la categoria DICHIARA
  // "non osservato in questa sessione" (mai anticipare una positiva).
  const sum = await modeSummary(rpc, {});
  assert.equal(sum.profileSelected, true);
  assert.equal(sum.operatorAuthorityAvailable, NONOBS, "senza osservazioni => non osservato: " + JSON.stringify(sum));
});

test("GD-T7c turno conversazionale SENZA strumenti => nessuna decisione positiva (non osservato)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt7c-"));
  const { gw, stub, port } = await bootGovernedStub(dir, [{ kind: "text", text: "solo conversazione" }]);
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gdt7c", kind: "core" })) as { sessionId?: string; id?: string };
  const sid = String(sess.sessionId ?? sess.id ?? "");
  await rpc("chat.send", { sessionId: sid, message: "ciao" });
  const sum = await modeSummary(rpc, { sessionId: sid });
  // Il percorso governato E' avvenuto (accounting osservato) ma NESSUN
  // dispatch => nessuna decisione positiva: la categoria resta onestamente
  // non osservata (un turno conversazionale NON alimenta la categoria).
  assert.notEqual(sum.accountingAvailable, NONOBS, "il percorso governato ha prodotto osservazioni: " + JSON.stringify(sum));
  assert.equal(sum.operatorAuthorityAvailable, NONOBS, "nessun dispatch => nessuna positività: " + JSON.stringify(sum));
});


// ============================================================================
// REV-G-001-107 P1 — witness GD-T7d: la decisione positiva del gate è
// attributed PER sessionId (provenienza additiva nell'ev toolDispatchAudit).
// Due sessioni: A con turno a tool (dispatch allowed), B conversazionale.
// B NON deve ereditare l'osservazione di A; l'evento audit tool.dispatch
// porta il campo sessionId della sessione A (provenienza verificabile).
// ============================================================================

test("GD-T7d attribuzione per sessionId: la sessione senza dispatch NON eredita la positività", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt7d-"));
  const outPath = join(dir, "gdt7d-output.txt");
  const { gw, stub, port } = await bootGovernedStub(dir, [
    // turno 1 (A): scalda la cache per-identità.
    { kind: "text", text: "risposta stub" },
    // turno 2 (A): tool_call write_file => dispatch ALLOWED con sessionId=A.
    { kind: "tool", name: "write_file", args: { path: outPath, content: "gdt7d" } },
    // turno 3 (A): risposta finale dopo il risultato del tool.
    { kind: "text", text: "fatto" },
    // turno (B): conversazionale puro.
    { kind: "text", text: "solo-beta" },
    { kind: "text", text: "fallback" },
  ]);
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sa = (await rpc("sessions.create", { title: "gdt7da", kind: "core" })) as { sessionId?: string; id?: string };
  const sidA = String(sa.sessionId ?? sa.id ?? "");
  const sb = (await rpc("sessions.create", { title: "gdt7db", kind: "core" })) as { sessionId?: string; id?: string };
  const sidB = String(sb.sessionId ?? sb.id ?? "");
  assert.ok(sidA && sidB, "due sessioni create");
  // A: turno conversazionale (scalda) + turno a tool. B: turno conversazionale.
  await rpc("chat.send", { sessionId: sidA, message: "ciao" });
  await rpc("chat.send", { sessionId: sidA, message: "scrivi il file di output" });
  await rpc("chat.send", { sessionId: sidB, message: "solo conversazione" });
  // A: decisione positiva osservata e attribuita alla sessione A.
  const sumA = await modeSummary(rpc, { sessionId: sidA });
  const authA = String(sumA.operatorAuthorityAvailable);
  assert.ok(authA.includes("decisione positiva osservata"), "A: decisione positiva osservata: " + authA);
  assert.ok(authA.includes("gate allowed con contesto governato"), "A: testo canonico: " + authA);
  // B: NESSUNA eredità dall'osservazione di A (sessioni distinte).
  const sumB = await modeSummary(rpc, { sessionId: sidB });
  assert.equal(sumB.operatorAuthorityAvailable, NONOBS, "B non eredita la positività di A: " + JSON.stringify(sumB));
  // PROVENIENZA: l'evento audit tool.dispatch (allowed) porta sessionId=A.
  const auditPath = join(dir, "audit", "audit.jsonl");
  assert.ok(existsSync(auditPath), "audit presente: " + auditPath);
  const lines = readFileSync(auditPath, "utf-8").split("\n").filter((l) => l.trim().length > 0);
  const dispatchEvents = lines
    .map((l) => { try { return JSON.parse(l) as Record<string, any>; } catch { return null; } })
    .filter((e): e is Record<string, any> => e !== null && e.event === "tool.dispatch" && e.meta?.decision === "allowed");
  assert.ok(dispatchEvents.length > 0, "almeno un tool.dispatch allowed nell'audit");
  const withSid = dispatchEvents.filter((e) => String(e.meta?.sessionId ?? "") === sidA);
  assert.ok(withSid.length > 0, "l'evento allowed porta sessionId=A (provenienza): " + JSON.stringify(dispatchEvents.map((e) => e.meta)));
  // Il file È stato realmente scritto dal dispatch di A.
  assert.equal(readFileSync(outPath, "utf-8"), "gdt7d", "write_file eseguito realmente");
});

// ============================================================================
// REV-G-001-107 P2 — witness GD-T8: recupero a DUE categorie distinte.
//  «turno recuperato»  = errore + positività di componente + esito
//                        applicativo positivo (chat.message completed/stop);
//  «componente recuperato» = errore + positività di componente (senza
//                        requisito sull'esito applicativo).
// ============================================================================

test("GD-T8a errore poi turno riuscito => TURNO recuperato (e componente)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt8a-"));
  const { gw, stub, port } = await bootGovernedStub(
    dir,
    [{ kind: "fail" }, { kind: "text", text: "recupero" }, { kind: "text", text: "fallback" }],
    { failDelayMs: 60 },
  );
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gdt8a", kind: "core" })) as { sessionId?: string; id?: string };
  const sid = String(sess.sessionId ?? sess.id ?? "");
  assert.ok(sid, "session created");
  await rpc("chat.send", { sessionId: sid, message: "ciao" });   // inferenza FALLISCE => errore
  const sumMid = await modeSummary(rpc, { sessionId: sid });
  assert.ok(sumMid.lastError !== null, "errore osservato: " + JSON.stringify(sumMid));
  assert.equal(sumMid.recoveryObservedAfterError, false, "nessun recupero prima dell'errore: " + JSON.stringify(sumMid));
  await rpc("chat.send", { sessionId: sid, message: "ancora" }); // turno RIUSCITO => esito applicativo
  const sum = await modeSummary(rpc, { sessionId: sid });
  assert.ok(sum.lastError !== null, "l'errore resta osservato: " + JSON.stringify(sum));
  assert.equal(sum.recoveryComponentObservedAfterError, true, "componente recuperato: " + JSON.stringify(sum));
  assert.equal(sum.recoveryObservedAfterError, true, "TURNO recuperato (esito applicativo positivo dopo l'errore): " + JSON.stringify(sum));
});

test("GD-T8b errore poi errore => NESSUN recupero (né turno né componente)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt8b-"));
  const { gw, stub, port } = await bootGovernedStub(
    dir,
    [{ kind: "fail" }, { kind: "fail" }, { kind: "text", text: "fallback" }],
    { failDelayMs: 60 },
  );
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gdt8b", kind: "core" })) as { sessionId?: string; id?: string };
  const sid = String(sess.sessionId ?? sess.id ?? "");
  assert.ok(sid, "session created");
  await rpc("chat.send", { sessionId: sid, message: "ciao" });   // errore #1
  await rpc("chat.send", { sessionId: sid, message: "ancora" }); // errore #2
  const sum = await modeSummary(rpc, { sessionId: sid });
  assert.ok(sum.lastError !== null, "errore osservato: " + JSON.stringify(sum));
  // L'ULTIMO errore followa OGNI positività di componente => nessun recupero.
  assert.equal(sum.recoveryComponentObservedAfterError, false, "componente NON recuperato (ultimo errore dopo ogni positività): " + JSON.stringify(sum));
  assert.equal(sum.recoveryObservedAfterError, false, "turno NON recuperato: " + JSON.stringify(sum));
});

test("GD-T8c errore poi solo compilazione positiva SENZA esito applicativo => componente recuperato, turno NO", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-gdt8c-"));
  const outPath = join(dir, "gdt8c-output.txt");
  // Turno 1: inferenza FALLISCE => errore. Turno 2: la compilazione è
  // positiva (accounting/authoritative osservati DOPO l'errore) ma il turno
  // termina con guard death-loop (stesso tool_call ripetuto) => NESSUN
  // esito applicativo positivo (stopReason death-loop, NON completed/stop).
  const { gw, stub, port } = await bootGovernedStub(
    dir,
    [{ kind: "fail" }, { kind: "tool", name: "write_file", args: { path: outPath, content: "gdt8c" } }],
    { failDelayMs: 60 },
  );
  t.after(async () => { await gw.stop(); await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ws, rpc } = await rpcWs(port, TOKEN);
  t.after(() => ws.close());
  const sess = (await rpc("sessions.create", { title: "gdt8c", kind: "core" })) as { sessionId?: string; id?: string };
  const sid = String(sess.sessionId ?? sess.id ?? "");
  assert.ok(sid, "session created");
  await rpc("chat.send", { sessionId: sid, message: "ciao" }); // errore #1
  const sumMid = await modeSummary(rpc, { sessionId: sid });
  assert.ok(sumMid.lastError !== null, "errore osservato: " + JSON.stringify(sumMid));
  await rpc("chat.send", { sessionId: sid, message: "ripeti sempre lo stesso tool" }); // death-loop
  const sum = await modeSummary(rpc, { sessionId: sid });
  assert.ok(sum.lastError !== null, "l'errore resta osservato: " + JSON.stringify(sum));
  assert.equal(sum.recoveryComponentObservedAfterError, true, "componente recuperato (compilazione positiva DOPO l'errore): " + JSON.stringify(sum));
  assert.equal(sum.recoveryObservedAfterError, false, "turno NON recuperato (nessun esito applicativo positivo: death-loop): " + JSON.stringify(sum));
});
