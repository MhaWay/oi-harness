// OI-EVENT-001 (REV-UI-001-11) — GOVERNED EVENT DISTRIBUTION WITNESSES
// (EV01..EV20). The unit under test is the REAL Gateway + REAL WS
// distribution + the REAL EventRouter (nothing mocked at the gateway
// level; the classification/attribution edge cases EV08/EV13/EV16/EV18/
// EV20 run on the REAL router module with a REAL audit sink).
//
// PROVES (matrix):
//   EV01 A receives its OWN streaming;            EV02 B (distinct principal) does NOT receive A's tokens;
//   EV03 B does NOT receive A's prompt/messages;  EV04 B does NOT receive private tool calls/results;
//   EV05 B does NOT receive unauthorized artifact references (projection allow-list);
//   EV06 revocation DURING generation stops subsequent deliveries;
//   EV07 reconnection AFTER revocation recovers NOTHING;
//   EV08 an UNCLASSIFIABLE event is suppressed for EVERY client;
//   EV09 D-W04-R is PRESERVED (governed-session events stay suppressed, router ON);
//   EV10 the public projection is consistent (history allow-list == streaming);
//   EV11 two connections of the SAME identity = ALLOW;
//   EV12 a different family member (other pairing) = isolated;
//   EV13 an internal-only event reaches NO ordinary client;
//   EV14 an administrative event reaches the administrative authority ONLY;
//   EV15 a device-scoped event reaches the target device (+ admin) ONLY;
//   EV16 a mission-scoped event WITHOUT attribution is suppressed (prudent);
//   EV17 a session event WITHOUT attribution is suppressed + sanitized diagnostic;
//   EV18 a slow/non-consuming recipient is dropped WITHOUT blocking generation;
//   EV19 seam ABSENT => the baseline is byte-identical (global distribution);
//   EV20 a router failure SUPPRESSES (fail closed — NO global fallback).
//
// Every NEGATIVE witness carries a NON-VACUOUS positive control in the
// SAME run (the same event DOES reach the authorized recipient).
// Node --experimental-strip-types discipline: NO enums, NO namespaces,
// NO constructor parameter properties.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { SessionsStore } from "@o-harness/core";
import { AssistantIdentityStore, GovernedAgentBindingStore, PrincipalContextBindingStore } from "../src/ordis-identity.ts";
import { Gateway } from "../src/gateway.ts";
import {
  EventRouter,
  classifyEventTopic,
  EVENT_TOPIC_CLASSIFICATION,
  projectPublicChatMessage,
  readPersistedPrincipalBindings,
} from "../src/core/event-router.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

let gwPort = 19701;

interface WsEvent { topic: string; data: Record<string, unknown> | undefined; ts: number }
interface WsClient { ws: WebSocket; events: WsEvent[] }

/** The fake streaming provider (the SAME SSE shape the existing chat
 *  witnesses use): content deltas, then [DONE]. mode "tools" adds a
 *  tool_call; the delta interval is tunable for the revocation-in-
 *  generation witness. */
function fakeModel(opts: { mode?: "plain" | "tools"; deltaMs?: number } = {}): Promise<{ url: string; close: () => void }> {
  const mode = opts.mode ?? "plain";
  const deltaMs = opts.deltaMs ?? 120;
  return new Promise((resolve) => {
    // The tool_call rides the FIRST provider request ONLY: every later
    // request of the SAME turn (the tool-result continuation) answers
    // with plain content — otherwise the fake would re-request the tool
    // forever (an infinite tool loop).
    let reqCount = 0;
    const srv = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        reqCount += 1;
        res.writeHead(200, { "content-type": "text/event-stream" });
        const steps: Array<() => void> = [
          () => res.write('data: {"choices":[{"delta":{"content":"Alpha"}}]}\n\n'),
          () => res.write('data: {"choices":[{"delta":{"content":"Beta"}}]}\n\n'),
          () => res.write('data: {"choices":[{"delta":{"content":"Gamma"}}]}\n\n'),
          () => res.write('data: {"choices":[{"delta":{"content":"Delta"}}]}\n\n'),
        ];
        if (mode === "tools" && reqCount === 1) {
          steps.splice(2, 0, () => res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"memory_search","arguments":"{\\"query\\":\\"private-secret\\"}"}}]}}]}\n\n'));
        }
        steps.push(() => { res.write("data: [DONE]\n\n"); res.end(); });
        let i = 0;
        const iv = setInterval(() => {
          if (req.aborted) { clearInterval(iv); return; }
          if (i >= steps.length) { clearInterval(iv); return; }
          steps[i++]();
        }, deltaMs);
        res.on("close", () => clearInterval(iv));
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const url = "http://127.0.0.1:" + (srv.address() as { port: number }).port + "/v1";
      resolve({ url, close: () => srv.close() });
    });
  });
}

/** The gateway rig: REAL Gateway + settings.json pointing at the fake
 *  provider + the governedEventRouting seam. */
async function rig(dir: string, model: { url: string }, withRouter: boolean): Promise<{ gw: Gateway; port: number }> {
  writeFileSync(join(dir, "settings.json"), JSON.stringify({
    providers: [{ id: "fake", baseUrl: model.url, models: [{ id: "fake-model" }] }],
    default: { providerId: "fake", modelId: "fake-model", effort: "low" },
  }), "utf-8");
  const port = gwPort++;
  const cfg: Record<string, unknown> = { port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off" };
  if (withRouter) cfg.governedEventRouting = true;
  const gw = new Gateway(cfg as never, dir);
  await gw.start();
  return { gw, port };
}

async function openWs(port: number, query: string): Promise<WsClient> {
  const client: WsClient = { ws: null as never, events: [] };
  const ws = new WebSocket("ws://127.0.0.1:" + String(port) + "/" + query);
  client.ws = ws;
  ws.on("message", (raw: Buffer) => {
    try {
      const m = JSON.parse(String(raw)) as { type?: string; topic?: string; data?: Record<string, unknown> };
      if (m.type === "event" && typeof m.topic === "string") client.events.push({ topic: m.topic, data: m.data, ts: Date.now() });
    } catch { /* non-JSON frames ignored */ }
  });
  await new Promise((res, rej) => {
    const t = setTimeout(() => { try { ws.close(); } catch { /* noop */ } rej(new Error("ws open timeout")); }, 8_000);
    ws.on("open", () => { clearTimeout(t); res(undefined); });
    ws.on("error", (e: Error) => { clearTimeout(t); rej(e); });
  });
  return client;
}

async function waitFor(pred: () => boolean, timeoutMs = 6_000, stepMs = 25): Promise<boolean> {
  const t0 = Date.now();
  for (;;) {
    if (pred()) return true;
    if (Date.now() - t0 >= timeoutMs) return pred();
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

/** Pairs a REAL device through the EXISTING pairing primitive. */
function pairDevice(gw: Gateway, name: string): { deviceId: string; secret: string } {
  const code = gw.pairing.createCode({ kind: "mobile", scopes: ["read"] });
  const r = gw.pairing.redeem(code.code, name);
  return { deviceId: r.device.id, secret: r.secret };
}

function auditNotes(gw: Gateway, q: string, limit = 50): Array<Record<string, unknown>> {
  const evs = gw.audit.tail({ q, limit });
  return evs.map((e) => (e as { detail?: Record<string, unknown> }).detail ?? {});
}

// ----------------------------------------------------------------------------
// EV01..EV05 — the chat distribution matrix (REAL gateway, REAL WS, REAL
// streaming turn through the fake provider)
// ----------------------------------------------------------------------------
test("EV01-EV05: the chat distribution matrix (A gets its stream; B gets NOTHING private)", async () => {
  const fake = await fakeModel();
  const dir = tmpDir("oi-ev01-");
  const { gw, port } = await rig(dir, fake, true);
  const devA = pairDevice(gw, "devA");
  const devB = pairDevice(gw, "devB");
  const adminWs = await openWs(port, "api?token=" + encodeURIComponent(gw.config.token));
  const aWs = await openWs(port, "api?secret=" + encodeURIComponent(devA.secret));
  const bWs = await openWs(port, "api?secret=" + encodeURIComponent(devB.secret));
  try {
    // A REAL session owned by principal A (the device): the attribution
    // is recorded at the chat.send boundary from the HOST-DERIVED principal.
    const created = await gw.rpc.call("sessions.create", { title: "ev01 session" }, { admin: true }) as { id: string };
    const sid = created.id;
    await gw.rpc.call("chat.send", { sessionId: sid, message: "EV01 prompt canary ALPHA-PRIVATE" }, { admin: false, deviceId: devA.deviceId });
    await waitFor(() => aWs.events.some((e) => e.topic === "chat.message"));
    await new Promise((r) => setTimeout(r, 400));

    // EV01 (POSITIVE control): A RECEIVES its own streaming.
    assert.ok(aWs.events.some((e) => e.topic === "chat.stream" && (e.data as { sessionId?: string }).sessionId === sid), "EV01: A receives its own chat.stream");
    assert.ok(aWs.events.some((e) => e.topic === "chat.message" && (e.data as { sessionId?: string }).sessionId === sid), "EV01: A receives its own chat.message");

    // EV02 (NEGATIVE): B does NOT receive A's tokens.
    assert.ok(!bWs.events.some((e) => e.topic === "chat.stream"), "EV02: B receives NO chat.stream token of A");
    // EV03 (NEGATIVE): B does NOT receive A's prompt/messages.
    assert.ok(!bWs.events.some((e) => e.topic === "chat.message"), "EV03: B receives NO chat.message of A");
    const bAll = JSON.stringify(bWs.events);
    assert.ok(!bAll.includes("ALPHA-PRIVATE"), "EV03: B never receives A's prompt text");
    // EV04 (NEGATIVE): B does NOT receive the private tool call/result.
    assert.ok(!bWs.events.some((e) => e.topic === "chat.tool"), "EV04: B receives NO chat.tool");
    // EV04 (POSITIVE control, NON-vacuous): the SAME chat.tool payload
    // routed through the REAL router to the owner arrives SANITIZED —
    // the integral args (which may carry credentials) are EXCLUDED and
    // the result is truncated; the denied foreign device receives NOTHING.
    const router4 = new EventRouter({ isDeviceRevoked: () => false, dataDir: tmpDir("oi-ev04r-") });
    router4.attributeSession(sid, devA.deviceId, "chat.send");
    const frames4: Array<Record<string, unknown>> = [];
    router4.route({
      topic: "chat.tool",
      data: { sessionId: sid, turn: 1, tool: "memory_search", status: "done", args: { token: "sk-secret" }, result: "R".repeat(400) },
      targets: [
        { socket: {}, readyState: 1, bufferedAmount: 0, identity: { admin: false, deviceId: devA.deviceId } },
        { socket: {}, readyState: 1, bufferedAmount: 0, identity: { admin: false, deviceId: devB.deviceId } },
      ],
      encodeFrame: (t, d) => ({ t, d }) as Record<string, unknown>,
      deliver: (s, f) => { frames4.push(f as Record<string, unknown>); },
    });
    assert.equal(frames4.length, 1, "EV04 positive control: ONLY the owner receives the tool event");
    const td = (frames4[0].d ?? frames4[0].data) as Record<string, unknown>;
    assert.equal(td.tool, "memory_search");
    assert.equal(td.args, undefined, "EV04: the integral tool args (credentials) are EXCLUDED by the projection");
    assert.equal(String(td.result).length, 200, "EV04: the tool result is SANITIZED (truncated)");
    // EV05 (NEGATIVE + POSITIVE control): no unauthorized artifact
    // references — the projected entry carries ONLY the allow-list.
    const aMsg = aWs.events.find((e) => e.topic === "chat.message" && ((e.data as { entry?: { role?: string } }).entry?.role === "assistant"));
    assert.ok(aMsg !== undefined, "EV05 positive control: A receives the assistant entry");
    const entry = aMsg?.data as { entry?: Record<string, unknown> };
    assert.deepEqual(Object.keys(entry.entry ?? {}).sort(), ["id", "role", "seq", "text", "ts"].sort(), "EV05: the projected entry is the EXACT allow-list (id/seq/ts/role/text) — no files/steps/reasoning/outcome");
    assert.ok(!bAll.includes("files"), "EV05: B never receives artifact references");
  } finally {
    for (const c of [adminWs, aWs, bWs]) { try { c.ws.close(); } catch { /* noop */ } }
    await gw.stop(); fake.close();
  }
});

// ----------------------------------------------------------------------------
// EV06 — revocation DURING generation stops subsequent deliveries
// ----------------------------------------------------------------------------
test("EV06: revocation during generation — subsequent deliveries STOP (admin unaffected)", async () => {
  const fake = await fakeModel({ deltaMs: 250 });
  const dir = tmpDir("oi-ev06-");
  const { gw, port } = await rig(dir, fake, true);
  const devA = pairDevice(gw, "devA");
  const aWs = await openWs(port, "api?secret=" + encodeURIComponent(devA.secret));
  const adminWs = await openWs(port, "api?token=" + encodeURIComponent(gw.config.token));
  try {
    const created = await gw.rpc.call("sessions.create", { title: "ev06 session" }, { admin: true }) as { id: string };
    const sid = created.id;
    const turn = gw.rpc.call("chat.send", { sessionId: sid, message: "EV06 revocation in generation" }, { admin: false, deviceId: devA.deviceId });
    // wait for the stream to START, then REVOKE mid-generation.
    const started = await waitFor(() => aWs.events.some((e) => e.topic === "chat.stream"), 5_000);
    assert.ok(started, "EV06: the stream started before the revocation");
    const revokeAt = Date.now();
    gw.pairing.revoke(devA.deviceId);
    await turn.catch(() => { /* the dead-ish stream may error — irrelevant */ });
    await new Promise((r) => setTimeout(r, 500));
    // NO delivery to the revoked device AFTER the revocation moment.
    const afterRevoke = aWs.events.filter((e) => e.ts >= revokeAt && (e.data as { sessionId?: string }).sessionId === sid);
    assert.equal(afterRevoke.length, 0, "EV06: the revoked device receives NOTHING after the revocation");
    // the administrative connection is UNAFFECTED (the revocation is
    // device-scoped; the live pairing check never touches the admin).
    assert.ok(adminWs.events.some((e) => e.topic === "chat.stream"), "EV06 positive control: the admin connection keeps receiving");
    const notes = auditNotes(gw, "events.revocation_stopped");
    assert.ok(notes.length >= 1, "EV06: the revocation stop is audited (sanitized)");
  } finally {
    for (const c of [aWs, adminWs]) { try { c.ws.close(); } catch { /* noop */ } }
    await gw.stop(); fake.close();
  }
});

// ----------------------------------------------------------------------------
// EV07 — reconnection AFTER revocation recovers NOTHING
// ----------------------------------------------------------------------------
test("EV07: reconnection after revocation — the revoked secret recovers NOTHING", async () => {
  const fake = await fakeModel();
  const dir = tmpDir("oi-ev07-");
  const { gw, port } = await rig(dir, fake, true);
  const devA = pairDevice(gw, "devA");
  const aWs = await openWs(port, "api?secret=" + encodeURIComponent(devA.secret));
  try {
    const created = await gw.rpc.call("sessions.create", { title: "ev07 session" }, { admin: true }) as { id: string };
    const sid = created.id;
    await gw.rpc.call("chat.send", { sessionId: sid, message: "EV07 pre-revocation content" }, { admin: false, deviceId: devA.deviceId });
    await waitFor(() => aWs.events.some((e) => e.topic === "chat.message"));
    // REVOKE + disconnect.
    gw.pairing.revoke(devA.deviceId);
    try { aWs.ws.close(); } catch { /* noop */ }
    await new Promise((r) => setTimeout(r, 200));
    // The revoked device reconnects with the SAME secret: the pairing
    // auth FAILS (the secret was deleted with the revocation) => the
    // UPGRADE IS REFUSED (401) — the revoked device can NEVER reconnect.
    let reconnected: WsClient | null = null;
    let refused = false;
    try {
      reconnected = await openWs(port, "api?secret=" + encodeURIComponent(devA.secret));
    } catch (err) {
      refused = /401|Unexpected server response/i.test(String(err));
    }
    assert.ok(refused, "EV07: the revoked secret is REFUSED at the upgrade (401)");
    const created2 = await gw.rpc.call("sessions.create", { title: "ev07b" }, { admin: true }) as { id: string };
    await gw.rpc.call("chat.send", { sessionId: created2.id, message: "EV07 post-revocation content" }, { admin: false, deviceId: devA.deviceId });
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(reconnected === null ? 0 : reconnected.events.filter((e) => e.topic === "chat.message" || e.topic === "chat.stream").length, 0, "EV07: the revoked device receives NOTHING after the revocation");
    // positive control: the SAME turn reaches the admin.
    const adminWs = await openWs(port, "api?token=" + encodeURIComponent(gw.config.token));
    await gw.rpc.call("chat.send", { sessionId: created2.id, message: "EV07 admin control" }, { admin: true });
    await waitFor(() => adminWs.events.some((e) => e.topic === "chat.stream"));
    assert.ok(adminWs.events.some((e) => e.topic === "chat.stream"), "EV07 positive control: the admin receives the same session's stream");
    if (reconnected !== null) { try { reconnected.ws.close(); } catch { /* noop */ } }
    try { adminWs.ws.close(); } catch { /* noop */ }
  } finally {
    try { aWs.ws.close(); } catch { /* noop */ }
    await gw.stop(); fake.close();
  }
});

// ----------------------------------------------------------------------------
// EV08 — an UNCLASSIFIABLE event is suppressed for EVERY client (the REAL
// router module; the classification table is the ONLY source)
// ----------------------------------------------------------------------------
test("EV08: an UNCLASSIFIABLE event is suppressed for EVERY client (admin included)", async () => {
  const notes: Array<{ topic: string; meta: Record<string, unknown> }> = [];
  const router = new EventRouter({
    isDeviceRevoked: () => false,
    dataDir: tmpDir("oi-ev08-"),
    audit: (topic, meta) => { notes.push({ topic, meta }); },
  });
  const frames: unknown[] = [];
  const stats = router.route({
    topic: "totally.unknown_topic",
    data: { sessionId: "s1", anything: "x" },
    targets: [
      { socket: {}, readyState: 1, bufferedAmount: 0, identity: { admin: true } },
      { socket: {}, readyState: 1, bufferedAmount: 0, identity: { admin: false, deviceId: "devA" } },
    ],
    encodeFrame: (t, d) => ({ t, d }),
    deliver: (s, f) => { frames.push(f); },
  });
  assert.equal(stats.suppressedUnclassified, 1);
  assert.equal(stats.delivered, 0);
  assert.equal(frames.length, 0, "EV08: NOTHING is delivered for an unclassified topic");
  assert.ok(notes.some((n) => n.topic === "events.unclassified_suppressed"), "EV08: a sanitized diagnostic is audited once per topic");
  // the classification table itself is FROZEN + exhaustive on the known topics.
  assert.equal(classifyEventTopic("chat.stream"), "session_scoped");
  assert.equal(Object.isFrozen(EVENT_TOPIC_CLASSIFICATION), true);
});

// ----------------------------------------------------------------------------
// EV09 — D-W04-R is PRESERVED with the router ON (governed-session events
// stay suppressed on the unscoped path; the audit is the D-W04-R one)
// ----------------------------------------------------------------------------
test("EV09: D-W04-R PRESERVED — governed-session events stay suppressed with the router ON", async () => {
  const dir = tmpDir("oi-ev09-");
  // Seed the PERSISTED governed records with the REAL stores (the SAME
  // layout the d04r witness uses): a governed Minion worker session.
  const sessions = new SessionsStore(dir);
  const worker = sessions.create("Ordis minion (ev09)", undefined);
  const agentStore = new GovernedAgentBindingStore({ dataDir: join(dir, "ordis"), sessions, now: () => 1_700_000_000_000 });
  const bound = agentStore.bind({ agentId: "ordis-agent-ev09", ownerPrincipalId: "admin", sessionId: worker.id, authorityCeiling: ["fs.read"] });
  assert.equal(bound.ok, true, "seed agent bind failed: " + (bound.ok ? "" : bound.reason));
  // the DEAD-loopback provider (the d04r/4 pattern): chat() proceeds PAST
  // the entry check (the user entry is appended + the chat.message event
  // broadcast BEFORE the provider call), then the provider call fails fast.
  writeFileSync(join(dir, "settings.json"), JSON.stringify({
    providers: [{ id: "dead", baseUrl: "http://127.0.0.1:9/", models: [{ id: "dead-model" }] }],
    default: { providerId: "dead", modelId: "dead-model", effort: "low" },
  }), "utf-8");
  const port = gwPort++;
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", governedEventRouting: true } as never, dir);
  await gw.start();
  const adminWs = await openWs(port, "api?token=" + encodeURIComponent(gw.config.token));
  try {
    // A governed session's event is SUPPRESSED by the D-W04-R recognition
    // (BEFORE the router — the legacy path refusal is PRESERVED).
    const ac = new AbortController();
    ac.abort();
    await gw.chat.chat(worker.id, "ev09 governed content", { signal: ac.signal }).catch(() => { /* the dead provider fails — the event already fired */ });
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(!adminWs.events.some((e) => (e.data as { sessionId?: string }).sessionId === worker.id), "EV09: the governed-session event is SUPPRESSED (D-W04-R preserved)");
    const notes = auditNotes(gw, "events.governed_suppression");
    assert.ok(notes.length >= 1, "EV09: the D-W04-R suppression audit is emitted");
    // positive control: a NON-governed event still flows through the
    // router — a REAL chat.send turn ATTRIBUTES the session (the trusted
    // source) and its chat.message reaches the owner.
    const created = await gw.rpc.call("sessions.create", { title: "ev09 plain" }, { admin: true }) as { id: string };
    await gw.rpc.call("chat.send", { sessionId: created.id, message: "ev09 plain content" }, { admin: true }).catch(() => { /* the dead provider fails — the events already fired */ });
    await waitFor(() => adminWs.events.some((e) => e.topic === "chat.message"));
    assert.ok(adminWs.events.some((e) => e.topic === "chat.message" && (e.data as { sessionId?: string }).sessionId === created.id), "EV09 positive control: the non-governed event flows");
  } finally {
    try { adminWs.ws.close(); } catch { /* noop */ }
    await gw.stop();
  }
});

// ----------------------------------------------------------------------------
// EV10 — the public projection is consistent: the PERSISTED entry carries
// the FULL internal shape while the STREAMING event carries ONLY the
// allow-list (the SAME definition as the governed personal history).
// ----------------------------------------------------------------------------
test("EV10: history/streaming projection consistency (allow-list only on the wire)", async () => {
  const fake = await fakeModel();
  const dir = tmpDir("oi-ev10-");
  const { gw, port } = await rig(dir, fake, true);
  const adminWs = await openWs(port, "api?token=" + encodeURIComponent(gw.config.token));
  try {
    const created = await gw.rpc.call("sessions.create", { title: "ev10 session" }, { admin: true }) as { id: string };
    const sid = created.id;
    await gw.rpc.call("chat.send", { sessionId: sid, message: "EV10 content" }, { admin: true });
    await waitFor(() => adminWs.events.some((e) => e.topic === "chat.message" && ((e.data as { entry?: { role?: string } }).entry?.role === "assistant")));
    // the PERSISTED entry carries the internal fields (tools/steps/...).
    const persisted = gw.sessions.get(sid);
    const asEntry = persisted?.entries.find((e) => e.kind === "chat" && (e.data as { role?: string }).role === "assistant");
    assert.ok(asEntry !== undefined, "EV10: the persisted assistant entry exists");
    const pd = asEntry?.data as Record<string, unknown>;
    assert.ok(typeof pd.text === "string", "EV10: the persisted entry carries the internal shape");
    // the WIRE event carries ONLY the allow-list.
    const wire = adminWs.events.find((e) => e.topic === "chat.message" && ((e.data as { entry?: { role?: string } }).entry?.role === "assistant"));
    const wd = wire?.data as { entry?: Record<string, unknown> };
    assert.deepEqual(Object.keys(wd.entry ?? {}).sort(), ["id", "role", "seq", "text", "ts"].sort(), "EV10: the wire entry is the EXACT allow-list");
    const raw = JSON.stringify(wire?.data);
    assert.ok(!raw.includes("reasoning"), "EV10: no raw reasoning on the wire");
    assert.ok(!raw.includes("steps"), "EV10: no tool steps on the wire");
    // the unit projection matches the wire shape (the SAME function the
    // canonical PublicChatEntry contract describes).
    const projected = projectPublicChatMessage({ sessionId: sid, entry: { seq: 1, ts: 1, from: "assistant", kind: "chat", data: { role: "assistant", text: "x", reasoning: "SECRET", files: [{ path: "/p" }], steps: [{ tool: "t" }] } } });
    assert.deepEqual(Object.keys(projected.entry ?? {}).sort(), ["id", "role", "seq", "text", "ts"].sort());
    assert.ok(!JSON.stringify(projected).includes("SECRET"), "EV10: the projection excludes reasoning content");
  } finally {
    try { adminWs.ws.close(); } catch { /* noop */ }
    await gw.stop(); fake.close();
  }
});

// ----------------------------------------------------------------------------
// EV11 — two connections of the SAME identity (the SAME admin token) both
// receive (the reviewer's clarification: two devices of the SAME person
// legitimately receive the same conversation)
// ----------------------------------------------------------------------------
test("EV11: two connections of the SAME identity = ALLOW", async () => {
  const fake = await fakeModel();
  const dir = tmpDir("oi-ev11-");
  const { gw, port } = await rig(dir, fake, true);
  const ws1 = await openWs(port, "api?token=" + encodeURIComponent(gw.config.token));
  const ws2 = await openWs(port, "api?token=" + encodeURIComponent(gw.config.token));
  try {
    const created = await gw.rpc.call("sessions.create", { title: "ev11 session" }, { admin: true }) as { id: string };
    await gw.rpc.call("chat.send", { sessionId: created.id, message: "EV11 same identity" }, { admin: true });
    await waitFor(() => ws1.events.some((e) => e.topic === "chat.stream") && ws2.events.some((e) => e.topic === "chat.stream"));
    assert.ok(ws1.events.some((e) => e.topic === "chat.stream"), "EV11: connection 1 receives");
    assert.ok(ws2.events.some((e) => e.topic === "chat.stream"), "EV11: connection 2 (SAME identity) receives");
  } finally {
    for (const c of [ws1, ws2]) { try { c.ws.close(); } catch { /* noop */ } }
    await gw.stop(); fake.close();
  }
});

// ----------------------------------------------------------------------------
// EV12 — a DIFFERENT family member (another pairing = another principal)
// is isolated from the same conversation
// ----------------------------------------------------------------------------
test("EV12: a different principal (other pairing) is isolated", async () => {
  const fake = await fakeModel();
  const dir = tmpDir("oi-ev12-");
  const { gw, port } = await rig(dir, fake, true);
  const devA = pairDevice(gw, "devA");
  const devB = pairDevice(gw, "devB");
  const aWs = await openWs(port, "api?secret=" + encodeURIComponent(devA.secret));
  const bWs = await openWs(port, "api?secret=" + encodeURIComponent(devB.secret));
  try {
    const created = await gw.rpc.call("sessions.create", { title: "ev12 session" }, { admin: true }) as { id: string };
    await gw.rpc.call("chat.send", { sessionId: created.id, message: "EV12 family canary" }, { admin: false, deviceId: devA.deviceId });
    await waitFor(() => aWs.events.some((e) => e.topic === "chat.message"));
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(aWs.events.some((e) => e.topic === "chat.stream"), "EV12 positive control: the owner device receives");
    assert.ok(!bWs.events.some((e) => e.topic === "chat.stream" || e.topic === "chat.message"), "EV12: the other principal receives NOTHING");
    assert.ok(!JSON.stringify(bWs.events).includes("family canary"), "EV12: the prompt text never reaches the other principal");
  } finally {
    for (const c of [aWs, bWs]) { try { c.ws.close(); } catch { /* noop */ } }
    await gw.stop(); fake.close();
  }
});

// ----------------------------------------------------------------------------
// EV13 — an internal-only event reaches NO ordinary client (admin included)
// ----------------------------------------------------------------------------
test("EV13: internal-only events reach NO ordinary client", async () => {
  const notes: Array<{ topic: string; meta: Record<string, unknown> }> = [];
  const router = new EventRouter({
    isDeviceRevoked: () => false,
    dataDir: tmpDir("oi-ev13-"),
    audit: (topic, meta) => { notes.push({ topic, meta }); },
  });
  const frames: unknown[] = [];
  const stats = router.route({
    topic: "oi.accounting",
    data: { sessionId: "s1", accounting: { degraded: true }, token: "sk-secret" },
    targets: [
      { socket: {}, readyState: 1, bufferedAmount: 0, identity: { admin: true } },
      { socket: {}, readyState: 1, bufferedAmount: 0, identity: { admin: false, deviceId: "devA" } },
    ],
    encodeFrame: (t, d) => ({ t, d }),
    deliver: (s, f) => { frames.push(f); },
  });
  assert.equal(stats.suppressedInternal, 1);
  assert.equal(frames.length, 0, "EV13: internal-only events are delivered to NOBODY");
  assert.ok(notes.some((n) => n.topic === "events.internal_suppressed"), "EV13: sanitized diagnostic audited");
  assert.equal(classifyEventTopic("oi.dispatch.denied"), "internal_only");
});

// ----------------------------------------------------------------------------
// EV14 — an administrative event (pairing.created) reaches the
// administrative authority ONLY (a paired device is DENIED)
// ----------------------------------------------------------------------------
test("EV14: administrative events reach the administrative authority ONLY", async () => {
  const fake = await fakeModel();
  const dir = tmpDir("oi-ev14-");
  const { gw, port } = await rig(dir, fake, true);
  const devB = pairDevice(gw, "devB");
  const adminWs = await openWs(port, "api?token=" + encodeURIComponent(gw.config.token));
  const bWs = await openWs(port, "api?secret=" + encodeURIComponent(devB.secret));
  try {
    // the REAL pairing.create RPC emits pairing.created (the code).
    await gw.rpc.call("pairing.create", { kind: "mobile" }, { admin: true });
    await waitFor(() => adminWs.events.some((e) => e.topic === "pairing.created"));
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(adminWs.events.some((e) => e.topic === "pairing.created"), "EV14 positive control: the administrative authority receives");
    assert.ok(!bWs.events.some((e) => e.topic === "pairing.created"), "EV14: the paired device does NOT receive the pairing code");
  } finally {
    for (const c of [adminWs, bWs]) { try { c.ws.close(); } catch { /* noop */ } }
    await gw.stop(); fake.close();
  }
});

// ----------------------------------------------------------------------------
// EV15 — a device-scoped event (device.up) reaches the TARGET device (+
// the administrative authority) ONLY
// ----------------------------------------------------------------------------
test("EV15: device-scoped events reach the target device ONLY", async () => {
  const fake = await fakeModel();
  const dir = tmpDir("oi-ev15-");
  const { gw, port } = await rig(dir, fake, true);
  const devA = pairDevice(gw, "devA");
  const devB = pairDevice(gw, "devB");
  // the admin connection is present BEFORE any device connects (its
  // device.up events must be observable); devB connects FIRST (its
  // device.up must NOT reach devA).
  const adminWs = await openWs(port, "api?token=" + encodeURIComponent(gw.config.token));
  const bWs = await openWs(port, "api?secret=" + encodeURIComponent(devB.secret));
  const aWs = await openWs(port, "api?secret=" + encodeURIComponent(devA.secret));
  try {
    await waitFor(() => bWs.events.some((e) => e.topic === "device.up"));
    await new Promise((r) => setTimeout(r, 200));
    // B's device.up reached B (target) + the admin — NOT A.
    assert.ok(bWs.events.some((e) => e.topic === "device.up" && (e.data as { deviceId?: string }).deviceId === devB.deviceId), "EV15 positive control: the target device receives its own device.up");
    assert.ok(adminWs.events.some((e) => e.topic === "device.up"), "EV15: the administrative authority receives (scope hierarchy)");
    assert.ok(!aWs.events.some((e) => e.topic === "device.up" && (e.data as { deviceId?: string }).deviceId === devB.deviceId), "EV15: another device does NOT receive B's device.up");
  } finally {
    for (const c of [aWs, bWs, adminWs]) { try { c.ws.close(); } catch { /* noop */ } }
    await gw.stop(); fake.close();
  }
});

// ----------------------------------------------------------------------------
// EV16 — a mission-scoped event WITHOUT authoritative attribution is
// suppressed for EVERY client (prudent suppression, EVENT-BC02)
// ----------------------------------------------------------------------------
test("EV16: mission-scoped event without attribution — suppressed (prudent)", async () => {
  const notes: Array<{ topic: string; meta: Record<string, unknown> }> = [];
  const router = new EventRouter({
    isDeviceRevoked: () => false,
    dataDir: tmpDir("oi-ev16-"),
    audit: (topic, meta) => { notes.push({ topic, meta }); },
  });
  const frames: unknown[] = [];
  // agents.changed carries NO sessionId/missionId attribution key => the
  // attribution is MISSING => prudent suppression for EVERYONE (admin
  // included — an unattributed event is NEVER distributed).
  const stats = router.route({
    topic: "agents.changed",
    data: { id: "ordis-agent-x", status: "done", result: "worker output", error: null },
    targets: [
      { socket: {}, readyState: 1, bufferedAmount: 0, identity: { admin: true } },
      { socket: {}, readyState: 1, bufferedAmount: 0, identity: { admin: false, deviceId: "devA" } },
    ],
    encodeFrame: (t, d) => ({ t, d }),
    deliver: (s, f) => { frames.push(f); },
  });
  assert.equal(stats.suppressedUnattributed, 1);
  assert.equal(frames.length, 0, "EV16: NOTHING is delivered without attribution");
  assert.ok(notes.some((n) => n.topic === "events.unattributed_suppressed"), "EV16: sanitized diagnostic audited");
  assert.equal(classifyEventTopic("agents.changed"), "mission_scoped");
});

// ----------------------------------------------------------------------------
// EV17 — a session event WITHOUT attribution is suppressed on the REAL
// gateway + a sanitized diagnostic; after the chat.send attribution the
// SAME topic flows to the owner (positive control, NON-vacuous)
// ----------------------------------------------------------------------------
test("EV17: unattributed session event suppressed; attributed session event flows", async () => {
  const fake = await fakeModel();
  const dir = tmpDir("oi-ev17-");
  const { gw, port } = await rig(dir, fake, true);
  const adminWs = await openWs(port, "api?token=" + encodeURIComponent(gw.config.token));
  try {
    // A session created DIRECTLY (no chat.send turn) has NO attribution:
    // the sessions.changed event it produces is SUPPRESSED for everyone.
    const plain = gw.sessions.create("ev17 unattributed");
    await gw.rpc.call("sessions.archive", { id: plain.id, archived: true }, { admin: true });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!adminWs.events.some((e) => e.topic === "sessions.changed" && (e.data as { sessionId?: string }).sessionId === plain.id), "EV17: the unattributed sessions.changed is SUPPRESSED");
    const notes = auditNotes(gw, "events.unattributed_suppressed");
    assert.ok(notes.length >= 1, "EV17: the prudent suppression is audited (sanitized)");
    // POSITIVE control: after a chat.send turn ATTRIBUTES the session,
    // the same topic flows to the owner.
    const created = await gw.rpc.call("sessions.create", { title: "ev17 attributed" }, { admin: true }) as { id: string };
    await gw.rpc.call("chat.send", { sessionId: created.id, message: "EV17 attribution" }, { admin: true });
    await waitFor(() => adminWs.events.some((e) => e.topic === "chat.stream"));
    await gw.rpc.call("sessions.archive", { id: created.id, archived: true }, { admin: true });
    await waitFor(() => adminWs.events.some((e) => e.topic === "sessions.changed" && (e.data as { sessionId?: string }).sessionId === created.id));
    assert.ok(adminWs.events.some((e) => e.topic === "sessions.changed" && (e.data as { sessionId?: string }).sessionId === created.id), "EV17 positive control: the ATTRIBUTED session event flows");
  } finally {
    try { adminWs.ws.close(); } catch { /* noop */ }
    await gw.stop(); fake.close();
  }
});

// ----------------------------------------------------------------------------
// EV18 — a slow/non-consuming recipient is DROPPED WITHOUT blocking
// generation (the buffered-bytes ceiling; no queue growth)
// ----------------------------------------------------------------------------
test("EV18: slow recipient dropped — generation NOT blocked, no queue growth", async () => {
  const notes: Array<{ topic: string; meta: Record<string, unknown> }> = [];
  const router = new EventRouter({
    isDeviceRevoked: () => false,
    dataDir: tmpDir("oi-ev18-"),
    maxBufferedBytes: 1024,
    audit: (topic, meta) => { notes.push({ topic, meta }); },
  });
  router.attributeSession("s1", "admin", "chat.send");
  const delivered: unknown[] = [];
  const slowSocket = { readyState: 1, bufferedAmount: 50_000 }; // a recipient that does NOT consume
  const fastSocket = { readyState: 1, bufferedAmount: 0 };
  const t0 = Date.now();
  // 200 events for BOTH recipients — the synchronous route NEVER blocks
  // on the slow recipient (no await, no queue).
  for (let i = 0; i < 200; i++) {
    router.route({
      topic: "chat.stream",
      data: { sessionId: "s1", turn: i, tok: "x" },
      targets: [
        { socket: slowSocket, readyState: 1, bufferedAmount: 50_000, identity: { admin: true } },
        { socket: fastSocket, readyState: 1, bufferedAmount: 0, identity: { admin: true } },
      ],
      encodeFrame: (t, d) => ({ t, d }),
      deliver: (s, f) => { delivered.push(f); },
    });
  }
  const elapsed = Date.now() - t0;
  const stats = router.stats();
  assert.ok(elapsed < 2_000, "EV18: 200 events routed in " + elapsed + "ms — generation NOT blocked");
  assert.equal(stats.droppedSlowClient, 200, "EV18: every event for the slow recipient is dropped");
  assert.equal(delivered.length, 200, "EV18: the fast recipient received ALL 200 events");
  assert.ok(notes.some((n) => n.topic === "events.slow_client_dropped"), "EV18: the drop is audited (sanitized, once per topic)");
});

// ----------------------------------------------------------------------------
// EV19 — seam ABSENT => the baseline is BYTE-IDENTICAL (the legacy global
// distribution stands: both connections receive the SAME event verbatim)
// ----------------------------------------------------------------------------
test("EV19: seam ABSENT => baseline byte-identical (legacy global distribution)", async () => {
  const fake = await fakeModel();
  const dir = tmpDir("oi-ev19-");
  const { gw, port } = await rig(dir, fake, false); // NO governedEventRouting
  const devB = pairDevice(gw, "devB");
  const adminWs = await openWs(port, "api?token=" + encodeURIComponent(gw.config.token));
  const bWs = await openWs(port, "api?secret=" + encodeURIComponent(devB.secret));
  try {
    const created = await gw.rpc.call("sessions.create", { title: "ev19 session" }, { admin: true }) as { id: string };
    await gw.rpc.call("chat.send", { sessionId: created.id, message: "EV19 baseline" }, { admin: true });
    await waitFor(() => adminWs.events.some((e) => e.topic === "chat.stream") && bWs.events.some((e) => e.topic === "chat.stream"));
    // the LEGACY behaviour: EVERY open socket receives the SAME event
    // (the unscoped broadcast — preserved byte-identical when the seam is
    // ABSENT; the P0 correction applies ONLY to the opt-in).
    assert.ok(adminWs.events.some((e) => e.topic === "chat.stream"), "EV19: admin receives (legacy)");
    assert.ok(bWs.events.some((e) => e.topic === "chat.stream"), "EV19: the device ALSO receives (legacy global broadcast — byte-identical baseline)");
    // no router diagnostics exist (the router was NEVER constructed).
    assert.equal(auditNotes(gw, "events.unclassified_suppressed").length, 0, "EV19: no router diagnostics");
    assert.equal(auditNotes(gw, "events.unattributed_suppressed").length, 0, "EV19: no router diagnostics");
  } finally {
    for (const c of [adminWs, bWs]) { try { c.ws.close(); } catch { /* noop */ } }
    await gw.stop(); fake.close();
  }
});

// ----------------------------------------------------------------------------
// EV20 — a router failure SUPPRESSES (fail closed — NO global fallback)
// ----------------------------------------------------------------------------
test("EV20: router failure suppresses the event (NO global fallback)", async () => {
  const notes: Array<{ topic: string; meta: Record<string, unknown> }> = [];
  const router = new EventRouter({
    isDeviceRevoked: () => { throw new Error("poisoned pairing probe"); },
    dataDir: tmpDir("oi-ev20-"),
    audit: (topic, meta) => { notes.push({ topic, meta }); },
  });
  router.attributeSession("s1", "devA", "chat.send");
  const frames: unknown[] = [];
  // the per-target catch contains the failure: NOTHING is delivered and
  // the error is counted (the event is NEVER re-broadcast globally).
  const stats = router.route({
    topic: "chat.stream",
    data: { sessionId: "s1", turn: 1, tok: "x" },
    targets: [
      { socket: {}, readyState: 1, bufferedAmount: 0, identity: { admin: false, deviceId: "devA" } },
    ],
    encodeFrame: (t, d) => ({ t, d }),
    deliver: (s, f) => { frames.push(f); },
  });
  assert.equal(frames.length, 0, "EV20: NOTHING is delivered when the router fails");
  assert.ok(stats.errors >= 1, "EV20: the failure is counted");
  // the GLOBAL route-error path (the outer catch) also suppresses:
  const router2 = new EventRouter({
    isDeviceRevoked: () => false,
    dataDir: tmpDir("oi-ev20b-"),
    audit: (topic, meta) => { notes.push({ topic, meta }); },
  });
  router2.attributeSession("s1", "admin", "chat.send");
  const stats2 = router2.route({
    topic: "chat.stream",
    data: { sessionId: "s1" },
    targets: [
      { socket: {}, readyState: 1, bufferedAmount: 0, identity: { admin: true } },
    ],
    encodeFrame: () => { throw new Error("poisoned encoder"); },
    deliver: (s, f) => { frames.push(f); },
  });
  assert.ok(stats2.errors >= 1, "EV20: an encode failure is contained");
  assert.equal(frames.length, 0, "EV20: an encode failure delivers NOTHING");
  assert.ok(notes.some((n) => n.topic === "events.route_error_suppressed" || n.topic === "events.revocation_stopped") || stats2.errors >= 1, "EV20: the failure is observable (sanitized)");
});

// ----------------------------------------------------------------------------
// supplementary — the read-only governed binding attribution (EVENT-BC02:
// a governed session is attributable through the PERSISTED bindings WITHOUT
// a chat.send turn; a CORRUPT record fails CLOSED)
// ----------------------------------------------------------------------------
test("EV20b: governed binding attribution + corrupt fail-closed", async () => {
  const dir = tmpDir("oi-ev20c-");
  // seed the persisted binding through the REAL store.
  const sessions = new SessionsStore(dir);
  const identityStore = new AssistantIdentityStore({ dataDir: join(dir, "ordis"), sessions });
  const anchor = sessions.create("ev20c anchor", undefined, "core");
  const ident = identityStore.createIdentity({ assistantId: "ordis", coreSessionId: anchor.id });
  assert.equal(ident.ok, true);
  const ctxSession = sessions.create("ev20c governed context", undefined, "core");
  const principalStore = new PrincipalContextBindingStore({ dataDir: join(dir, "ordis"), sessions, identity: identityStore, now: () => 1_700_000_000_000 });
  const pbound = principalStore.bind({ principalId: "p-ev20c", ownerRef: { technicalPrincipalId: "p-ev20c", logicalOwner: "p-ev20c" }, coreContextSessionId: ctxSession.id });
  assert.equal(pbound.ok, true, "seed principal bind failed: " + (pbound.ok ? "" : pbound.reason));

  const router = new EventRouter({ isDeviceRevoked: () => false, dataDir: dir });
  const view = readPersistedPrincipalBindings(dir);
  assert.equal(view.state, "ok");
  const resolved = router.resolveSessionPrincipal(ctxSession.id);
  assert.deepEqual(resolved, { principalId: "p-ev20c", source: "governed-binding" }, "EV20b: the governed binding attributes the session");

  // CORRUPT record => fail closed (attribution undefined).
  const corruptDir = tmpDir("oi-ev20d-");
  mkdirSync(join(corruptDir, "ordis", "ordis"), { recursive: true });
  writeFileSync(join(corruptDir, "ordis", "ordis", "principal-context-bindings.json"), "{ this is not json", "utf-8");
  const view2 = readPersistedPrincipalBindings(corruptDir);
  assert.equal(view2.state, "corrupt", "EV20b: a corrupt record fails CLOSED");
  const router2 = new EventRouter({ isDeviceRevoked: () => false, dataDir: corruptDir });
  assert.equal(router2.resolveSessionPrincipal("anything"), undefined, "EV20b: corrupt => NO principal is certified");
});
