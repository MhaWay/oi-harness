// D-W04 (REV-D-001-04) — REQUIREMENT 1: PERSISTED_NON_DOWNGRADE +
// LEGACY_BYPASS_FORBIDDEN.
//
// The legacy surface (agents.spawn / agents.list / agents.get / agents.kill
// and the AgentRuntime recovery path) must RECOGNIZE governed Ordis entities
// from the PERSISTED governed registry and apply governed-surface discipline
// or REFUSE — EVEN WITH the D-001 opt-OFF: a governed record persisted
// during a prior opt-ON period is NEVER downgraded into a plain legacy
// minion. A governed id can NEVER become a legacy dependency (no laundering
// of governed work through the legacy loop).
//
// PROVES (REAL persistence + REAL recognition + REAL legacy runtime + REAL
// gateway RPC surface — the unit under test is NEVER mocked):
//   1a legacy get/kill REFUSE a persisted governed entity (the refusal is
//      recorded through the recognition hook — D-09 audit trail);
//   1b legacy spawn REFUSES a governed id in dependsOn (a NON-governed
//      dependency still proceeds — legacy preserved);
//   1c opt-OFF: NO OrdisIntegration is constructed ANYWHERE in this file;
//      a registry persisted during a prior opt-ON period is STILL
//      recognized — including across a runtime restart (recognition reads
//      the PERSISTED registry, never in-memory state);
//   1d corrupt governed registry => the legacy boundary FAILS CLOSED for
//      id-scoped operations; repairing the registry restores legacy;
//   1e the recovery path: load() QUARANTINES a recognized record (the
//      legacy recovery semantics NEVER apply to it) while NON-governed
//      records keep the legacy semantics verbatim;
//   1f no registry => the legacy surface is bit-identical (with the hook
//      wired and with the hook absent);
//   1g the REAL gateway RPC surface (opt-OFF gateway): agents.get /
//      agents.kill on a governed id REFUSE with the governed reason and the
//      refusal is audited; a plain minion still spawns and lists.
//
// TEST FILE ONLY — no production file is touched. Node
// --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, MemoryStore } from "@o-harness/core";
import { AgentRuntime } from "../src/agents.ts";
import { GovernedAgentBindingStore, readPersistedGovernedAgentRegistry } from "../src/ordis-identity.ts";
import { Gateway } from "../src/gateway.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

/** No default model configured => a spawned legacy minion fails its loop
 *  immediately (no network, no hang). The guards under test act BEFORE any
 *  execution, so this stub is inert for them. */
const SETTINGS_NONE = { resolveDefault: () => undefined } as any;

/** A dead-loopback model config => the minion's loop stays RUNNING (the
 *  provider call fails asynchronously, ECONNREFUSED) — deterministic for
 *  kill-semantics assertions (the synchronous test phase always observes
 *  status "running" before any IO completes). */
const SETTINGS_DEAD = {
  resolveDefault: () => ({
    baseUrl: "http://127.0.0.1:9/",
    apiKey: undefined,
    model: { id: "dead-model" },
    effort: "low",
  }),
} as any;

const GOVERNED_ID = "ordis-agent-dw04-1";

interface RefusalRec { op: string; id: string; reason: string; }

/** The recognition hook — the SAME shape the real gateway injects (it reads
 *  the persisted governed registry under <dir>/ordis through the real
 *  readPersistedGovernedAgentRegistry; corrupt => FAIL CLOSED). */
function recognitionHook(dir: string, refusals: RefusalRec[]) {
  return {
    governedIdRefusal: (id: string) => {
      const rec = readPersistedGovernedAgentRegistry(join(dir, "ordis"));
      if (rec.state === "corrupt") {
        return "governed recognition: the persisted governed registry is CORRUPT (" + String(rec.reason) + ") — the legacy surface FAILS CLOSED (D-W04 persisted non-downgrade)";
      }
      if (rec.ids.has(id)) {
        return "governed entity '" + id + "' — the legacy surface REFUSES (persisted non-downgrade; governed discipline applies — use the scoped governed surface)";
      }
      return null;
    },
    onGovernedRefusal: (op: string, id: string, reason: string) => { refusals.push({ op, id, reason }); },
  };
}

function makeRuntime(dir: string, opts: { storeDir?: string; settings?: unknown } = {}) {
  const sessions = new SessionsStore(join(dir, "sessions"));
  const memory = new MemoryStore(join(dir, "memory"));
  const refusals: RefusalRec[] = [];
  const rt = new AgentRuntime({
    settings: (opts.settings ?? SETTINGS_NONE) as any,
    sessions,
    memory,
    callDevice: async () => ({}),
    onChange: () => {},
    ...(opts.storeDir ? { storeDir: opts.storeDir } : {}),
    ...recognitionHook(dir, refusals),
  });
  return { rt, sessions, refusals };
}

/** Seed the PERSISTED governed registry with the REAL store (the same
 *  store the governed path uses — dataDir mirrors the gateway layout:
 *  <dir>/ordis/ordis/governed-agent-bindings.json). */
function seedRegistry(dir: string, agentIds: string[]): { store: GovernedAgentBindingStore; sessions: SessionsStore } {
  const sessions = new SessionsStore(join(dir, "sessions"));
  const store = new GovernedAgentBindingStore({ dataDir: join(dir, "ordis"), sessions, now: () => 1_700_000_000_000 });
  for (const agentId of agentIds) {
    const worker = sessions.create("worker " + agentId);
    const r = store.bind({ agentId, ownerPrincipalId: "admin", sessionId: worker.id, authorityCeiling: ["fs.read"] });
    assert.equal(r.ok, true, "seed bind failed for " + agentId + ": " + (r.ok ? "" : r.reason));
  }
  return { store, sessions };
}

function registryFile(dir: string): string {
  return join(dir, "ordis", "ordis", "governed-agent-bindings.json");
}// ----------------------------------------------------------------------------
// 1a — legacy get/kill REFUSE a persisted governed entity
// ----------------------------------------------------------------------------
test("D-W04/1a: the legacy surface REFUSES a persisted governed entity on get/kill (recognition from the persisted registry; the refusal is recorded)", () => {
  const dir = tmpDir("oi-d04-1a-");
  seedRegistry(dir, [GOVERNED_ID]);
  const { rt, refusals } = makeRuntime(dir);

  // Recognition sees the persisted governed id.
  const rec = readPersistedGovernedAgentRegistry(join(dir, "ordis"));
  assert.equal(rec.state, "ok");
  assert.ok(rec.ids.has(GOVERNED_ID));

  // get() REFUSES (never serves the governed entity as a plain minion).
  assert.throws(() => rt.get(GOVERNED_ID), /governed entity/);
  // kill() REFUSES (governed cancellation runs through the governed path).
  assert.throws(() => rt.kill(GOVERNED_ID), /governed entity/);

  // The refusals were recorded (D-09 trail through the hook).
  const ops = refusals.map((r) => r.op);
  assert.ok(ops.includes("get"), "get refusal recorded");
  assert.ok(ops.includes("kill"), "kill refusal recorded");
  for (const r of refusals) {
    assert.equal(r.id, GOVERNED_ID);
    assert.match(r.reason, /governed entity/);
  }

  // A NON-governed id is untouched (get returns undefined — unknown, not refused).
  assert.equal(rt.get("ffffffff"), undefined);
  assert.equal(refusals.length, 2, "no refusal for a non-governed id");
});

// ----------------------------------------------------------------------------
// 1b — legacy spawn REFUSES a governed dependency (no laundering)
// ----------------------------------------------------------------------------
test("D-W04/1b: legacy spawn REFUSES a governed id in dependsOn; a NON-governed dependency still proceeds (legacy preserved)", () => {
  const dir = tmpDir("oi-d04-1b-");
  seedRegistry(dir, [GOVERNED_ID]);
  const { rt, refusals } = makeRuntime(dir, { settings: SETTINGS_DEAD });

  // A governed dependency is REFUSED (the legacy loop must never adopt a
  // governed entity as a dependency — non-downgrade).
  assert.throws(() => rt.spawn("laundered governed work", { dependsOn: [GOVERNED_ID] }), /governed entity/);
  assert.ok(refusals.some((r) => r.op === "spawn.dependsOn" && r.id === GOVERNED_ID));

  // A NON-governed (unknown) dependency still proceeds (D-S05 legacy
  // semantics: an absent predecessor is satisfied — legacy preserved).
  const m = rt.spawn("plain task", { dependsOn: ["ffffffff"] });
  assert.ok(m.id);
  assert.ok(rt.list().some((x) => x.id === m.id));

  // kill the spawned minion synchronously (status "running" before any
  // microtask can run — deterministic).
  assert.equal(rt.kill(m.id), true);
});

// ----------------------------------------------------------------------------
// 1c — opt-OFF: recognition survives WITHOUT any OrdisIntegration, across a
//      runtime restart (the registry is PERSISTED, not in-memory)
// ----------------------------------------------------------------------------
test("D-W04/1c: opt-OFF — NO OrdisIntegration exists anywhere; a registry persisted during a prior opt-ON period is STILL recognized, across a runtime restart", () => {
  const dir = tmpDir("oi-d04-1c-");
  // "Prior opt-ON period": the REAL governed store persists the record.
  seedRegistry(dir, [GOVERNED_ID]);
  assert.ok(existsSync(registryFile(dir)));

  // "Opt-OFF restart": a FRESH legacy runtime with the recognition hook —
  // no OrdisIntegration is constructed in this file AT ALL.
  const first = makeRuntime(dir);
  assert.throws(() => first.rt.get(GOVERNED_ID), /governed entity/);

  // A SECOND fresh runtime (restart) over the SAME persisted registry —
  // recognition reads the persisted file, never in-memory state.
  const second = makeRuntime(dir);
  assert.throws(() => second.rt.get(GOVERNED_ID), /governed entity/);
  assert.throws(() => second.rt.spawn("t", { dependsOn: [GOVERNED_ID] }), /governed entity/);

  // The registry file itself is untouched by recognition (READ-ONLY).
  const persisted = JSON.parse(readFileSync(registryFile(dir), "utf-8"));
  assert.ok(Array.isArray(persisted));
  assert.equal(persisted[0].agentId, GOVERNED_ID);
});// ----------------------------------------------------------------------------
// 1d — corrupt governed registry => the legacy boundary FAILS CLOSED
// ----------------------------------------------------------------------------
test("D-W04/1d: corrupt governed registry => id-scoped legacy operations FAIL CLOSED; repairing the registry restores the legacy surface", () => {
  const dir = tmpDir("oi-d04-1d-");
  seedRegistry(dir, [GOVERNED_ID]);
  const { rt } = makeRuntime(dir);
  const m = rt.spawn("plain minion", {});
  assert.ok(m.id);

  // Corrupt the registry (garbage bytes).
  writeFileSync(registryFile(dir), "{ this is not a governed registry", "utf-8");
  const rec = readPersistedGovernedAgentRegistry(join(dir, "ordis"));
  assert.equal(rec.state, "corrupt");

  // FAIL CLOSED: even a NON-governed id is refused (an unreadable governed
  // registry can never certify any id as non-governed).
  assert.throws(() => rt.get(m.id), /FAILS CLOSED/);
  assert.throws(() => rt.get(GOVERNED_ID), /FAILS CLOSED/);
  // list() excludes everything (fail-closed exclusion — no plain-minion
  // listing while recognition is unavailable).
  assert.deepEqual(rt.list(), []);

  // Repair: a VALID empty registry => the legacy surface is restored.
  writeFileSync(registryFile(dir), "[]", "utf-8");
  const repaired = readPersistedGovernedAgentRegistry(join(dir, "ordis"));
  assert.equal(repaired.state, "ok");
  assert.equal(repaired.ids.size, 0);
  assert.ok(rt.get(m.id));
  assert.ok(rt.list().some((x) => x.id === m.id));
});

// ----------------------------------------------------------------------------
// 1e — the recovery path: load() QUARANTINES recognized records
// ----------------------------------------------------------------------------
test("D-W04/1e: recovery path — load() QUARANTINES a recognized record (legacy recovery semantics NEVER apply to it); NON-governed records keep the legacy semantics verbatim", () => {
  const dir = tmpDir("oi-d04-1e-");
  seedRegistry(dir, [GOVERNED_ID]);
  const storeDir = join(dir, "minions");
  mkdirSync(storeDir, { recursive: true });
  // A laundered legacy store file: a governed id + two plain records.
  writeFileSync(join(storeDir, "minions.json"), JSON.stringify({
    savedAt: Date.now(),
    minions: [
      { id: GOVERNED_ID, title: "laundered", task: "t", status: "running", createdAt: 1, sessionId: GOVERNED_ID, maxTurns: 12, turnsUsed: 0 },
      { id: "aaa11111", title: "plain-done", task: "t", status: "done", createdAt: 2, sessionId: "aaa11111", maxTurns: 12, turnsUsed: 0, result: "ok" },
      { id: "bbb22222", title: "plain-running", task: "t", status: "running", createdAt: 3, sessionId: "bbb22222", maxTurns: 12, turnsUsed: 0 },
    ],
  }), "utf-8");

  const { rt, refusals } = makeRuntime(dir, { storeDir });
  rt.load();

  // The recognized record is QUARANTINED: get() refuses it (it was never
  // adopted by the legacy runtime).
  assert.throws(() => rt.get(GOVERNED_ID), /governed entity/);
  assert.ok(refusals.some((r) => r.op === "load" && r.id === GOVERNED_ID));

  // NON-governed records keep the legacy recovery semantics verbatim:
  // "done" stays done; "running" => "error (interrupted)".
  const listed = rt.list();
  assert.ok(listed.some((x) => x.id === "aaa11111" && x.status === "done"));
  assert.ok(listed.some((x) => x.id === "bbb22222" && x.status === "error" && /interrupted/.test(String(x.error))));
  assert.ok(!listed.some((x) => x.id === GOVERNED_ID), "the governed record is NEVER listed as a plain minion");

  // The legacy store file on disk is untouched by recognition (READ-ONLY);
  // the governed registry remains the authoritative record.
  const raw = JSON.parse(readFileSync(join(storeDir, "minions.json"), "utf-8"));
  assert.ok(raw.minions.some((x: { id: string }) => x.id === GOVERNED_ID));
});

// ----------------------------------------------------------------------------
// 1f — no registry => the legacy surface is bit-identical
// ----------------------------------------------------------------------------
test("D-W04/1f: no governed registry => the legacy surface is bit-identical (hook wired AND hook absent)", () => {
  const dir = tmpDir("oi-d04-1f-");
  // No registry seeded — the recognition state is "absent".
  const rec = readPersistedGovernedAgentRegistry(join(dir, "ordis"));
  assert.equal(rec.state, "absent");
  assert.equal(rec.ids.size, 0);

  // With the hook wired: every id passes (recognition returns null).
  const withHook = makeRuntime(dir, { settings: SETTINGS_DEAD });
  const m1 = withHook.rt.spawn("task one", {});
  assert.ok(m1.id);
  assert.ok(withHook.rt.get(m1.id));
  assert.ok(withHook.rt.list().some((x) => x.id === m1.id));
  assert.equal(withHook.rt.kill(m1.id), true);
  assert.deepEqual(withHook.refusals, []);

  // Without the hook (the legacy baseline shape): identical behaviour.
  const sessions = new SessionsStore(join(dir, "sessions2"));
  const memory = new MemoryStore(join(dir, "memory2"));
  const bare = new AgentRuntime({
    settings: SETTINGS_DEAD,
    sessions,
    memory,
    callDevice: async () => ({}),
    onChange: () => {},
  });
  const m2 = bare.spawn("task two", {});
  assert.ok(m2.id);
  assert.ok(bare.get(m2.id));
  assert.equal(bare.kill(m2.id), true);
});

// ----------------------------------------------------------------------------
// 1g — the REAL gateway RPC surface (opt-OFF gateway)
// ----------------------------------------------------------------------------
let gwPort = 19351;
test("D-W04/1g: REAL gateway RPC surface (opt-OFF) — agents.get/agents.kill on a governed id REFUSE with the governed reason and are audited; a plain minion still spawns and lists", async () => {
  const dir = tmpDir("oi-d04-1g-");
  // "Prior opt-ON period": persist a governed record under the gateway data
  // dir (the SAME layout the gateway hook reads: <dir>/ordis/ordis/...).
  seedRegistry(dir, [GOVERNED_ID]);

  const gw = new Gateway({ port: gwPort++, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off" }, dir);
  await gw.start();
  try {
    // A plain legacy minion still spawns (legacy preserved).
    const spawned = await gw.rpc.call("agents.spawn", { task: "plain legacy task" }, { admin: true }) as { id: string };
    assert.ok(spawned.id);

    // The governed id is REFUSED through the REAL RPC surface.
    await assert.rejects(() => gw.rpc.call("agents.get", { id: GOVERNED_ID }, { admin: true }), /governed entity/);
    await assert.rejects(() => gw.rpc.call("agents.kill", { id: GOVERNED_ID }, { admin: true }), /governed entity/);

    // The plain minion is still served + listed; the governed id is absent.
    const got = await gw.rpc.call("agents.get", { id: spawned.id }, { admin: true }) as { id: string };
    assert.equal(got.id, spawned.id);
    const list = await gw.rpc.call("agents.list", {}, { admin: true }) as Array<{ id: string }>;
    assert.ok(list.some((x) => x.id === spawned.id));
    assert.ok(!list.some((x) => x.id === GOVERNED_ID));

    // The refusals are audited (D-09 trail: agents.governed_refusal).
    const events = gw.audit.tail({ q: "governed_refusal", limit: 50 });
    assert.ok(events.length >= 2, "governed refusal audited");
    const ops = events.map((e) => String((e.meta as { op?: string })?.op ?? ""));
    assert.ok(ops.includes("get"));
    assert.ok(ops.includes("kill"));
  } finally {
    await gw.stop();
  }
});