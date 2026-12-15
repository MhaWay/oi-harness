// D-W04-R (SESSION_AND_CONTEXT_ISOLATION, P0) — FOCUSED WITNESS.
//
// The D-W04 persisted non-downgrade discipline (governedIdRefusal on the
// legacy AGENT surfaces) is EXTENDED to SESSION ids: a governed (Minion
// worker / principal-context) session is recognized from the PERSISTED
// governed records (governed-agent-bindings.json +
// principal-context-bindings.json — the SAME files the governed stores
// already persist; NO new store, NO new write path) and the UN-SCOPED
// legacy surfaces (sessions.get/list/archive/create/append/delete/rename/
// export/pin/search, chat.send/abort/regenerate/history, the scheduler/
// initiative legacy callbacks, the in-chat dot tools and the event
// distribution) CONSERVATIVELY REFUSE / SUPPRESS it.
//
// PROVES (REAL persistence + REAL recognition + REAL gateway RPC surface
// + REAL WS distribution — the unit under test is NEVER mocked):
//   1  the legacy session surfaces REFUSE a persisted governed session
//      (opt-OFF; every refusal audited sessions.governed_refusal; a plain
//      session + the "main" session keep the legacy behaviour verbatim);
//   2  a CORRUPT governed record => the legacy surfaces FAIL CLOSED (even
//      a plain id is refused — no clean allow is ever fabricated);
//      repairing the record restores the legacy surface while the OTHER
//      governed record stays honored (persisted non-downgrade);
//   3  recognition SURVIVES a runtime restart (it reads the PERSISTED
//      records, never in-memory state); with NO persisted record the
//      legacy surface is BIT-IDENTICAL (no refusal, no audit);
//   4  event distribution NEVER broadcasts governed-session events to the
//      unscoped WS subscribers, while non-governed events still flow
//      (the suppression is audited events.governed_suppression);
//   5  the SCOPED governed path still works: an opt-ON delegate creates +
//      binds the governed Minion session; the legacy surfaces REFUSE it
//      (persisted non-downgrade) while ords.list still serves the owner.
//
// TEST FILE ONLY — no production file is touched. Node
// --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { SessionsStore } from "@o-harness/core";
import {
  AssistantIdentityStore,
  GovernedAgentBindingStore,
  PrincipalContextBindingStore,
  readPersistedGovernedSessionRegistry,
} from "../src/ordis-identity.ts";
import { Gateway } from "../src/gateway.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

let gwPort = 19481;

/** The gateway config shape the existing witnesses use (opt-OFF). */
function gwConfig(port: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", ...extra };
}

/** Seed the PERSISTED governed records with the REAL stores (the SAME
 *  layout the gateway + OrdisIntegration use: the governed records live
 *  at <dir>/ordis/ordis/*.json; recognition reads them READ-ONLY). The
 *  worker session is a governed Minion session (the GovernedAgentBinding
 *  contract carries the sessionId); the context session is a governed
 *  per-principal core context session (CF-D02). */
function seedGovernedRecords(dir: string): { workerSessionId: string; ctxSessionId: string } {
  const sessions = new SessionsStore(dir);
  const worker = sessions.create("Ordis minion (ordis-agent-d04r-1)", undefined);
  const agentStore = new GovernedAgentBindingStore({ dataDir: join(dir, "ordis"), sessions, now: () => 1_700_000_000_000 });
  const bound = agentStore.bind({ agentId: "ordis-agent-d04r-1", ownerPrincipalId: "admin", sessionId: worker.id, authorityCeiling: ["fs.read"] });
  assert.equal(bound.ok, true, "seed agent bind failed: " + (bound.ok ? "" : bound.reason));
  // The assistant identity (required by PrincipalContextBindingStore.bind).
  const identityStore = new AssistantIdentityStore({ dataDir: join(dir, "ordis"), sessions });
  const anchor = sessions.create("d04r anchor", undefined, "core");
  const ident = identityStore.createIdentity({ assistantId: "ordis", coreSessionId: anchor.id });
  assert.equal(ident.ok, true, "seed identity failed: " + (ident.ok ? "" : ident.reason));
  // The governed per-principal core context session (CF-D02).
  const ctxSession = sessions.create("Ordis context (p-d04r)", undefined, "core");
  const principalStore = new PrincipalContextBindingStore({ dataDir: join(dir, "ordis"), sessions, identity: identityStore, now: () => 1_700_000_000_000 });
  const pbound = principalStore.bind({ principalId: "p-d04r", ownerRef: { technicalPrincipalId: "p-d04r", logicalOwner: "p-d04r" }, coreContextSessionId: ctxSession.id });
  assert.equal(pbound.ok, true, "seed principal bind failed: " + (pbound.ok ? "" : pbound.reason));
  return { workerSessionId: worker.id, ctxSessionId: ctxSession.id };
}

async function waitFor(pred: () => boolean, timeoutMs = 5_000, stepMs = 25): Promise<boolean> {
  const t0 = Date.now();
  for (;;) {
    if (pred()) return true;
    if (Date.now() - t0 >= timeoutMs) return pred();
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

// ----------------------------------------------------------------------------
// 1 — the legacy session surfaces REFUSE a persisted governed session
// ----------------------------------------------------------------------------
test("D-W04-R/1: the legacy session surfaces REFUSE a persisted governed session (opt-OFF; audited; plain + 'main' untouched)", async () => {
  const dir = tmpDir("oi-d04r-1-");
  const { workerSessionId, ctxSessionId } = seedGovernedRecords(dir);
  const port = gwPort++;
  const gw = new Gateway(gwConfig(port) as never, dir);
  await gw.start();
  try {
    // The recognition itself sees BOTH governed session ids (the Minion
    // worker session AND the per-principal core context session).
    const rec = readPersistedGovernedSessionRegistry(join(dir, "ordis"));
    assert.equal(rec.state, "ok");
    assert.ok(rec.sessionIds.has(workerSessionId));
    assert.ok(rec.sessionIds.has(ctxSessionId));

    // sessions.get REFUSES (never serves governed session data).
    await assert.rejects(() => gw.rpc.call("sessions.get", { id: workerSessionId }, { admin: true }), /governed session/, "sessions.get worker");
    await assert.rejects(() => gw.rpc.call("sessions.get", { id: ctxSessionId }, { admin: true }), /governed session/, "sessions.get context");

    // Every mutating/reading surface refuses the governed id.
    const surfaces: Array<[string, Record<string, unknown>]> = [
      ["sessions.archive", { id: workerSessionId }],
      ["sessions.append", { id: workerSessionId, data: { text: "x" } }],
      ["sessions.delete", { id: workerSessionId }],
      ["sessions.rename", { id: workerSessionId, title: "hijack" }],
      ["sessions.export", { id: workerSessionId }],
      ["sessions.pin", { id: workerSessionId }],
      ["sessions.create", { id: workerSessionId, title: "hijack" }],
    ];
    for (const [method, params] of surfaces) {
      await assert.rejects(() => gw.rpc.call(method, params, { admin: true }), /governed session/, method);
    }

    // The LIST excludes the governed sessions; the SEARCH never returns them.
    const list = await gw.rpc.call("sessions.list", { includeArchived: true }, { admin: true }) as Array<{ id: string }>;
    assert.ok(!list.some((s) => s.id === workerSessionId), "the governed worker session is NEVER listed");
    assert.ok(!list.some((s) => s.id === ctxSessionId), "the governed context session is NEVER listed");
    const found = await gw.rpc.call("sessions.search", { q: "Ordis minion" }, { admin: true }) as Array<{ id: string }>;
    assert.ok(!found.some((h) => h.id === workerSessionId), "the governed session is NEVER searched");

    // The chat context surfaces refuse the governed session.
    await assert.rejects(() => gw.rpc.call("chat.history", { sessionId: workerSessionId }, { admin: true }), /governed session/, "chat.history");
    await assert.rejects(() => gw.rpc.call("chat.send", { sessionId: workerSessionId, message: "hi" }, { admin: true }), /governed session/, "chat.send");
    await assert.rejects(() => gw.rpc.call("chat.abort", { sessionId: workerSessionId }, { admin: true }), /governed session/, "chat.abort");

    // A plain (non-governed) session keeps the legacy behaviour verbatim.
    const plain = await gw.rpc.call("sessions.create", { title: "plain legacy" }, { admin: true }) as { id: string };
    assert.ok(plain.id);
    const gotPlain = await gw.rpc.call("sessions.get", { id: plain.id }, { admin: true });
    assert.ok(gotPlain, "the plain session is served");
    // The "main" session (the IW-1 id) is NOT governed and stays verbatim.
    const main = await gw.rpc.call("sessions.get", { id: "main" }, { admin: true });
    assert.ok(main, "the 'main' session is served (IW-1 id untouched)");
    const expMain = await gw.rpc.call("sessions.export", {}, { admin: true }) as { id: string; markdown: string };
    assert.equal(expMain.id, "main", "the export default ('main') works verbatim");
    assert.ok(typeof expMain.markdown === "string");

    // The refusals are audited (D-09 trail: sessions.governed_refusal).
    const events = gw.audit.tail({ q: "governed_refusal", limit: 100 });
    assert.ok(events.length >= 10, "every refusal is audited (got " + String(events.length) + ")");
    for (const e of events) {
      assert.ok(String((e.meta as { reason?: unknown })?.reason ?? "").length > 0, "the refusal carries a reason");
    }
  } finally {
    await gw.stop();
  }
});

// ----------------------------------------------------------------------------
// 2 — a CORRUPT governed record => the legacy surfaces FAIL CLOSED
// ----------------------------------------------------------------------------
test("D-W04-R/2: a CORRUPT governed record => the legacy session surfaces FAIL CLOSED (no clean allow); repairing restores the legacy surface (the other governed record stays honored)", async () => {
  const dir = tmpDir("oi-d04r-2-");
  const { workerSessionId, ctxSessionId } = seedGovernedRecords(dir);
  const port = gwPort++;
  const gw = new Gateway(gwConfig(port) as never, dir);
  await gw.start();
  try {
    // Corrupt the agent-binding record (garbage bytes).
    writeFileSync(join(dir, "ordis", "ordis", "governed-agent-bindings.json"), "{ this is not a governed registry", "utf-8");
    const rec = readPersistedGovernedSessionRegistry(join(dir, "ordis"));
    assert.equal(rec.state, "corrupt");

    // FAIL CLOSED: even a PLAIN session id is refused (an unreadable
    // governed record can never certify any session as non-governed).
    await assert.rejects(() => gw.rpc.call("sessions.get", { id: "main" }, { admin: true }), /FAILS CLOSED/, "plain 'main' fails closed");
    await assert.rejects(() => gw.rpc.call("sessions.get", { id: workerSessionId }, { admin: true }), /FAILS CLOSED/, "governed id fails closed");
    await assert.rejects(() => gw.rpc.call("sessions.list", {}, { admin: true }), /FAILS CLOSED/, "the list fails closed");
    await assert.rejects(() => gw.rpc.call("chat.history", { sessionId: "main" }, { admin: true }), /FAILS CLOSED/, "chat.history fails closed");

    // Repair: a VALID empty record restores the legacy surface.
    writeFileSync(join(dir, "ordis", "ordis", "governed-agent-bindings.json"), "[]", "utf-8");
    const main = await gw.rpc.call("sessions.get", { id: "main" }, { admin: true });
    assert.ok(main, "the legacy surface is restored after repair");
    // The OTHER governed record (the principal-context binding) is STILL
    // honored — persisted non-downgrade per record.
    await assert.rejects(() => gw.rpc.call("sessions.get", { id: ctxSessionId }, { admin: true }), /governed session/, "the principal-context session stays governed");
  } finally {
    await gw.stop();
  }
});

// ----------------------------------------------------------------------------
// 3 — restart persistence + opt-OFF bit-identity with NO persisted record
// ----------------------------------------------------------------------------
test("D-W04-R/3: recognition SURVIVES a runtime restart (persisted, opt-OFF); with NO persisted record the legacy surface is BIT-IDENTICAL", async () => {
  const dir = tmpDir("oi-d04r-3-");
  const { workerSessionId } = seedGovernedRecords(dir);

  // "Restart 1": an opt-OFF gateway over the persisted records.
  const gw1 = new Gateway(gwConfig(gwPort++) as never, dir);
  await gw1.start();
  try {
    await assert.rejects(() => gw1.rpc.call("sessions.get", { id: workerSessionId }, { admin: true }), /governed session/);
  } finally {
    await gw1.stop();
  }

  // "Restart 2": a FRESH gateway over the SAME persisted records —
  // recognition reads the PERSISTED records, never in-memory state.
  const gw2 = new Gateway(gwConfig(gwPort++) as never, dir);
  await gw2.start();
  try {
    await assert.rejects(() => gw2.rpc.call("sessions.get", { id: workerSessionId }, { admin: true }), /governed session/);
    const list = await gw2.rpc.call("sessions.list", {}, { admin: true }) as Array<{ id: string }>;
    assert.ok(!list.some((s) => s.id === workerSessionId), "the governed session is NEVER listed after a restart");
  } finally {
    await gw2.stop();
  }

  // Bit-identity: NO persisted record => recognition "absent" => the legacy
  // session surfaces behave verbatim (no refusal, no audit).
  const dir2 = tmpDir("oi-d04r-3b-");
  const rec = readPersistedGovernedSessionRegistry(join(dir2, "ordis"));
  assert.equal(rec.state, "absent");
  assert.equal(rec.sessionIds.size, 0);
  const gw3 = new Gateway(gwConfig(gwPort++) as never, dir2);
  await gw3.start();
  try {
    const main = await gw3.rpc.call("sessions.get", { id: "main" }, { admin: true });
    assert.ok(main);
    const created = await gw3.rpc.call("sessions.create", { title: "legacy baseline" }, { admin: true }) as { id: string };
    assert.ok(created.id);
    const got = await gw3.rpc.call("sessions.get", { id: created.id }, { admin: true });
    assert.ok(got);
    const evs = gw3.audit.tail({ q: "governed_refusal", limit: 50 });
    assert.equal(evs.length, 0, "no refusal is audited with no persisted governed record");
    const exp = await gw3.rpc.call("sessions.export", {}, { admin: true }) as { id: string };
    assert.equal(exp.id, "main");
  } finally {
    await gw3.stop();
  }
});

// ----------------------------------------------------------------------------
// 4 — event distribution: governed-session events are SUPPRESSED on the
//      unscoped WS distribution; non-governed events still flow
// ----------------------------------------------------------------------------
test("D-W04-R/4: event distribution NEVER broadcasts governed-session events to unscoped subscribers; non-governed events still flow (bit-identity)", async () => {
  const dir = tmpDir("oi-d04r-4-");
  const { workerSessionId } = seedGovernedRecords(dir);
  // A dead-loopback model config: chat() proceeds PAST the entry model check
  // (the user entry is appended + the chat.message event broadcast BEFORE
  // the provider call), then the provider call fails fast (aborted).
  writeFileSync(join(dir, "settings.json"), JSON.stringify({
    providers: [{ id: "dead", baseUrl: "http://127.0.0.1:9/", models: [{ id: "dead-model" }] }],
    default: { providerId: "dead", modelId: "dead-model", effort: "low" },
  }), "utf-8");
  const port = gwPort++;
  const gw = new Gateway(gwConfig(port) as never, dir);
  await gw.start();
  const events: Array<{ topic: string; data: { sessionId?: string } | undefined }> = [];
  const ws = new WebSocket("ws://127.0.0.1:" + String(port) + "/api?token=" + String(gw.config.token));
  ws.on("message", (raw: Buffer) => {
    try {
      const m = JSON.parse(String(raw)) as { type?: string; topic?: string; data?: { sessionId?: string } };
      if (m.type === "event" && typeof m.topic === "string") events.push({ topic: m.topic, data: m.data });
    } catch { /* non-JSON frames are ignored */ }
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => { try { ws.close(); } catch { /* noop */ } reject(new Error("ws open timeout")); }, 8_000);
    ws.on("open", () => { clearTimeout(t); resolve(undefined); });
    ws.on("error", (e: Error) => { clearTimeout(t); reject(e); });
  });
  try {
    // A NON-governed session's chat.message event FLOWS (bit-identity).
    const ac1 = new AbortController();
    ac1.abort();
    await gw.chat.chat("main", "d04r-event-witness", { signal: ac1.signal }).catch(() => { /* the dead provider fails — the event already fired */ });
    const flowed = await waitFor(() => events.some((e) => e.topic === "chat.message" && e.data?.sessionId === "main"));
    assert.ok(flowed, "the non-governed chat.message event flows to the WS subscriber");

    // A governed session's chat.message event NEVER reaches the WS client.
    const ac2 = new AbortController();
    ac2.abort();
    await gw.chat.chat(workerSessionId, "d04r-event-witness", { signal: ac2.signal }).catch(() => { /* as above */ });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!events.some((e) => e.data?.sessionId === workerSessionId), "the governed-session event is SUPPRESSED");
    const sup = gw.audit.tail({ q: "governed_suppression", limit: 20 });
    assert.ok(sup.length >= 1, "the suppression is audited (events.governed_suppression)");
    assert.ok(sup.some((e) => String((e.meta as { sessionId?: unknown })?.sessionId ?? "") === workerSessionId), "the suppression names the governed session");
  } finally {
    try { ws.close(); } catch { /* noop */ }
    await gw.stop();
  }
});

// ----------------------------------------------------------------------------
// 5 — the SCOPED governed path still works (opt-ON delegate; the legacy
//      surfaces refuse the governed Minion session; ords.list serves owner)
// ----------------------------------------------------------------------------
test("D-W04-R/5: the scoped governed path still works — an opt-ON delegate creates + binds the governed Minion session; the legacy surfaces REFUSE it; ords.list still serves the owner", async () => {
  const dir = tmpDir("oi-d04r-5-");
  // TWO-STAGE host flow (the SAME discipline as the D-W04/3 witness): the
  // assistant identity must EXIST at OrdisIntegration construction.
  const preSessions = new SessionsStore(dir);
  const anchor = preSessions.create("d04r core anchor", undefined, "core");
  const preIdentity = new AssistantIdentityStore({ dataDir: join(dir, "ordis"), sessions: preSessions });
  const created = preIdentity.createIdentity({ assistantId: "ordis", coreSessionId: anchor.id });
  assert.equal(created.ok, true, "identity pre-seed: " + (created.ok ? "" : created.reason));
  const port = gwPort++;
  const gw = new Gateway(gwConfig(port, {
    presenceGoverned: true,
    ordisGoverned: true,
    presenceOwnerAuthorizations: ["fs.read"],
    presencePrincipalPolicy: ["fs.read"],
    ordisDelegationRemit: ["fs.read"],
  }) as never, dir);
  await gw.start();
  // The host's standing grant (the SAME configuration surface as D-W04/3).
  gw.grants.grant("local", "fs.read");
  try {
    assert.ok(gw.ordis, "the D-001 surface is constructed (opt-ON)");
    const res = await gw.ordis!.delegate("admin", { task: "the d04r governed work", idempotencyKey: "d04r-5-k" });
    assert.equal(res.ok, true, "the governed work is ADMITTED: " + (res.ok ? "" : res.code + " " + res.reason));
    const agentId = res.ok ? res.agentId : "";
    const missionId = res.ok ? res.reference.missionId : "";
    assert.ok(agentId, "the governed agent id is returned");

    // The governed Minion session is persisted + bound — and RECOGNIZED
    // from the PERSISTED record (the binding carries the sessionId).
    const binding = gw.ordis!.agentBindings.getBinding(agentId);
    assert.ok(binding, "the governed agent binding exists");
    const minionSessionId = binding ? binding.sessionId : "";
    assert.ok(minionSessionId, "the binding carries the governed Minion session");
    const rec = readPersistedGovernedSessionRegistry(join(dir, "ordis"));
    assert.equal(rec.state, "ok");
    assert.ok(rec.sessionIds.has(minionSessionId), "the governed Minion session is recognized from the PERSISTED record");

    // The legacy surfaces REFUSE it (even while opt-ON — persisted
    // non-downgrade; the legacy surface NEVER serves governed data).
    await assert.rejects(() => gw.rpc.call("sessions.get", { id: minionSessionId }, { admin: true }), /governed session/);
    const list = await gw.rpc.call("sessions.list", { includeArchived: true }, { admin: true }) as Array<{ id: string }>;
    assert.ok(!list.some((s) => s.id === minionSessionId), "the governed Minion session is NEVER listed");
    await assert.rejects(() => gw.rpc.call("chat.history", { sessionId: minionSessionId }, { admin: true }), /governed session/);

    // The SCOPED governed path still works: the owner lists its OWN work.
    const listed = gw.ordis!.listMissions("admin");
    assert.equal(listed.ok, true);
    assert.ok(listed.ok && listed.value.some((v) => v.missionId === missionId), "the scoped ords surface serves the owner's own mission");
    // And the scoped ords RPC surface works over the REAL RPC path.
    const ordsList = await gw.rpc.call("ordis.list", {}, { admin: true }) as { ok: boolean; value?: Array<{ missionId: string }> };
    assert.equal(ordsList.ok, true);
    assert.ok((ordsList.value ?? []).some((v) => v.missionId === (res.ok ? res.reference.missionId : "")), "the scoped ords.list serves the owner");
  } finally {
    await gw.stop();
  }
});