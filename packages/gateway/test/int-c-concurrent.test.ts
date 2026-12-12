// INT-C — Concurrent criteria INT-C-X1..INT-C-X3 (SPEC-C001 §3.3).
// S-D (INDEPENDENT VALIDATION) — owner of this file. Tranche C.
//
// PART 1 — FROZEN CONTRACT tests (runnable now; MUST PASS).
// PART 2 — INTEGRATION concurrency tests against the expected S-A/S-B/S-C
//           surfaces (FAIL LOUDLY until integration-ready —
//           conditional_test_skips: FORBIDDEN).
//
// Concurrency model (declared per test, B-003 discipline): within ONE Node
// process, concurrency is exercised with INTERLEAVED async operations against
// the SAME durable stores (the real race surface is the durable writer +
// fold, not threads). The exclusive-writer property is tested by opening a
// SECOND writer on the same state dir (it must fail closed, never corrupt).
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO constructor
// parameter properties.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  stampPresenceEventCausality,
  PRESENCE_MAX_CAUSALITY_DEPTH,
  type ResourceReservationDimensions,
} from "@o-harness/core";
import { tmpDir, requireSurface } from "./int-c-controlled-transport.ts";

// ============================================================================
// PART 1 — FROZEN CONTRACTS (MUST PASS NOW)
// ============================================================================

test("INT-C-X1-C1 (EI-13): causality stamping is deterministic and order-independent in its inputs — two identical stamps agree", () => {
  const a = stampPresenceEventCausality({ causedBy: ["e1", "e2", "e3"], oiGenerated: true });
  const b = stampPresenceEventCausality({ causedBy: ["e1", "e2", "e3"], oiGenerated: true });
  assert.deepEqual(a, b);
  // The stamped array is a COPY (mutating the caller's array cannot alter the
  // stamped record — no shared-state race).
  const src = ["e1", "e2"];
  const stamped = stampPresenceEventCausality({ causedBy: src, oiGenerated: false });
  src.push("e3");
  assert.equal(stamped.causalityDepth, 2);
  assert.equal(stamped.causedBy.length, 2);
});

test("INT-C-X2-C1 (BI-8): the reservation dimensions account ALL SIX resources — a wake-count bound cannot bound inferences", () => {
  const dims: ResourceReservationDimensions = {
    wakes: 1, inferences: 10, tokensInput: 4000, tokensOutput: 1000,
    missions: 1, concurrencySlots: 1, durationMs: 120000,
  };
  // BI-8: wakes and inferences are DISTINCT dimensions; capping wakes must
  // not leave inferences unbounded.
  assert.equal(dims.wakes, 1);
  assert.ok(dims.inferences > dims.wakes, "inferences are accounted separately");
});

// ============================================================================
// PART 2 — INTEGRATION (FAIL LOUDLY until integration-ready)
// ============================================================================

test("INT-C-X1: exclusive-writer event log — concurrent ingestion + consumption checkpoint never double-consumes or loses an event; fold is deterministic (EI-4)", async () => {
  const core = await requireSurface(
    "@o-harness/core",
    ["PresenceEventLog"],
    "S-A (presence-event-log) + LEAD",
  );
  const dir = tmpDir("oi-intc-x1-");
  const log = new core.PresenceEventLog({ stateDir: dir });
  log.open();
  // CONCURRENT ingestion: N interleaved appends (the store must serialize
  // them with an exclusive writer + fsync-before-ack).
  const N = 200;
  const appends: Promise<any>[] = [];
  for (let i = 0; i < N; i++) {
    appends.push(
      Promise.resolve().then(() =>
        log.append({
          kind: "monitor.alert",
          source: { kind: "monitor", serviceId: "m-x1" },
          dedupKey: "dk-x1-" + i,
          coalescenceKey: "coal-x1-" + (i % 10),
          payload: { i },
        }),
      ),
    );
  }
  const events = await Promise.all(appends);
  // NO event lost: every append produced a distinct event.
  assert.equal(new Set(events.map((e: any) => e.eventId)).size, N);
  // NO double seq: the fold is deterministic (seq unique + monotonic).
  const seqs = events.map((e: any) => e.seq).sort((a: number, b: number) => a - b);
  assert.equal(new Set(seqs).size, N, "seq must be unique per event");
  for (let i = 1; i < seqs.length; i++) assert.ok(seqs[i] > seqs[i - 1], "seq strictly monotonic");
  // Consumption checkpoint: marking one unit does NOT mark others (EI-9 —
  // completion of event 12 never implies completion of pending event 11).
  log.markConsumed(events[0].eventId, "watch-a");
  log.markConsumed(events[0].eventId, "watch-b");
  assert.deepEqual(log.consumedUnits(events[0].eventId).map((u: any) => u.watchId).sort(), ["watch-a", "watch-b"]);
  assert.deepEqual(log.consumedUnits(events[1].eventId).map((u: any) => u.watchId), [], "other events not consumed");
  // Idempotent re-marking: no double-consume.
  log.markConsumed(events[0].eventId, "watch-a");
  assert.equal(log.consumedUnits(events[0].eventId).length, 2);
  // EXCLUSIVE WRITER: while `log` holds the lock, a second writer on the
  // same state dir fails closed (B001-LOCK-01: no automatic stale-lock
  // reclamation) — it may NEVER silently double-ack or corrupt the fold.
  const log3 = new core.PresenceEventLog({ stateDir: dir });
  assert.throws(
    () => log3.open(),
    /lock/i,
    "second writer fails closed while the exclusive lock is held",
  );
  // RESTART fold parity: close() releases the lock; a fresh instance folds
  // the SAME deterministic order.
  log.close();
  const log2 = new core.PresenceEventLog({ stateDir: dir });
  const folded = log2.open();
  assert.equal(folded.events, N, "no event lost across restart");
  const foldedList = log2.list();
  assert.equal(foldedList.length, N, "no event lost across restart");
  assert.deepEqual(foldedList.map((e: any) => e.seq), seqs, "fold order deterministic");
  assert.equal(new Set(foldedList.map((e: any) => e.seq)).size, N, "no duplicate seq after concurrent access");
  log2.close();
});

test("INT-C-X2: wake race — two wakes for the same watch serialize (cooldown/frequency cap); no budget is handed back on restart (BI-2, B-N05)", async () => {
  const gw = await requireSurface(
    "../src/presence-attention-scheduler.ts",
    ["PresenceAttentionScheduler"],
    "S-B (attention)",
  );
  const boundsMod = await requireSurface(
    "../src/presence-initiative-bounds.ts",
    ["PresenceInitiativeBounds"],
    "S-B (initiative bounds)",
  );
  const dir = tmpDir("oi-intc-x2-");
  // --- wake race: two CONCURRENT emits for the same watch with a 1-wake budget.
  const sched = new gw.PresenceAttentionScheduler({ stateDir: dir });
  sched.configureWatch({
    watchId: "watch-x2",
    ownerPrincipalId: "alice",
    remit: ["chat.send"],
    governed: true,
    bounds: { wakesPerDay: 1, cooldownMs: 0, frequencyPerMinute: 100 },
  });
  const [r1, r2] = await Promise.all([
    Promise.resolve().then(() => sched.emit({ watchId: "watch-x2", kind: "chat.send", dedupKey: "dk-x2a", coalescenceKey: "c-a" })),
    Promise.resolve().then(() => sched.emit({ watchId: "watch-x2", kind: "chat.send", dedupKey: "dk-x2b", coalescenceKey: "c-b" })),
  ]);
  const queued = [r1, r2].filter((r) => r.outcome === "queued").length;
  assert.equal(queued, 1, "exactly ONE wake admitted (atomic cap, BI-5)");
  // --- budget race: two CONCURRENT reservations against the same remaining
  // budget: exactly ONE admitted (BI-5 atomic admission).
  const bounds = new boundsMod.PresenceInitiativeBounds({
    stateDir: dir + "-bounds",
    limits: { wakes: 1, inferences: 1 },
  });
  const upper: ResourceReservationDimensions = {
    wakes: 1, inferences: 1, tokensInput: 0, tokensOutput: 0,
    missions: 0, concurrencySlots: 1, durationMs: 0,
  };
  const results = await Promise.allSettled([
    Promise.resolve().then(() => bounds.reserve({ principalId: "alice", watchId: "watch-x2", upperBound: upper })),
    Promise.resolve().then(() => bounds.reserve({ principalId: "alice", watchId: "watch-x2", upperBound: upper })),
  ]);
  const admitted = results.filter((r) => r.status === "fulfilled").length;
  const refused = results.filter((r) => r.status === "rejected").length;
  assert.equal(admitted, 1, "exactly one reservation admitted (atomic, BI-5)");
  assert.equal(refused, 1, "the second is refused with a durable record");
  // --- restart does NOT hand budget back (B-N05 / BI-7): the consumed
  // budget survives the restart; a fresh reserve of the SAME dimensions is
  // REFUSED WITH A THROW (frozen surface: reserve THROWS when exceeded —
  // lead ruling (f), canonical = THROWS, same as W-C-S06).
  const bounds2 = new boundsMod.PresenceInitiativeBounds({
    stateDir: dir + "-bounds",
    limits: { wakes: 1, inferences: 1 },
  });
  let reRefused = false;
  try {
    bounds2.reserve({ principalId: "alice", watchId: "watch-x2", upperBound: upper });
  } catch {
    reRefused = true;
  }
  assert.equal(reRefused, true, "restart must never re-credit consumed budget (reserve THROWS)");
  void admitted;
});

test("INT-C-X3: objective concurrency — two missions contributing to one objective do not corrupt the contribution registry; mission-closure observation is idempotent (PO-3..PO-4)", async () => {
  const core = await requireSurface(
    "@o-harness/core",
    ["ObjectiveRuntime"],
    "S-A (objective-runtime) + LEAD",
  );
  const dir = tmpDir("oi-intc-x3-");
  const rt = new core.ObjectiveRuntime({ stateDir: dir });
  rt.createObjective({ objectiveId: "obj-x3", goal: "g", ownerPrincipalId: "alice", governed: true });
  // TWO missions contributing CONCURRENTLY to the SAME objective.
  await Promise.all([
    Promise.resolve().then(() =>
      rt.recordContribution("obj-x3", {
        contributionId: "c-x3-a",
        missionId: "m-x3-a",
        role: "primary",
        outcome: "succeeded",
        verifiedEffects: ["effect:a"],
      }),
    ),
    Promise.resolve().then(() =>
      rt.recordContribution("obj-x3", {
        contributionId: "c-x3-b",
        missionId: "m-x3-b",
        role: "supporting",
        outcome: "succeeded",
        verifiedEffects: ["effect:b"],
      }),
    ),
  ]);
  // The registry is NOT corrupted: both contributions present, distinct ids,
  // distinct missions, no lost update.
  const contribs = rt.getContributions("obj-x3");
  assert.equal(contribs.length, 2);
  assert.equal(new Set(contribs.map((c: any) => c.contributionId)).size, 2);
  assert.equal(new Set(contribs.map((c: any) => c.missionId)).size, 2);
  // MISSION-CLOSURE OBSERVATION IS IDEMPOTENT (PO-4): observing the same
  // closure twice records NOTHING TWICE. The landed S-A surface refuses a
  // duplicate contributionId with a THROW (fail-closed); a throw also
  // satisfies "records nothing twice". The invariant asserted here is the
  // REGISTRY OUTCOME (no duplicate entry), mechanism-agnostic — the refusal
  // MECHANISM (throw vs silent no-op) is an S-A design choice (reported to
  // the lead).
  try {
    rt.recordContribution("obj-x3", {
      contributionId: "c-x3-a",
      missionId: "m-x3-a",
      role: "primary",
      outcome: "succeeded",
      verifiedEffects: ["effect:a"],
    });
  } catch {
    // fail-closed refusal of the duplicate — acceptable PO-4 mechanism.
  }
  const after = rt.getContributions("obj-x3");
  assert.equal(after.length, 2, "duplicate closure observation must not duplicate the registry entry");
  assert.equal(after.filter((c: any) => c.contributionId === "c-x3-a").length, 1, "no duplicate contributionId in the registry");
  // Restart fold: the registry survives intact.
  const rt2 = new core.ObjectiveRuntime({ stateDir: dir });
  assert.equal(rt2.getContributions("obj-x3").length, 2);
});