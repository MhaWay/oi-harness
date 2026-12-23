/**
 * G001-P14-R17 — Persistent Assistant Benchmark (Track B): P1 Phase A
 * OFFLINE drivers (PA-02, PA-03, PA-04).
 *
 * Deterministic scenario drivers over the REAL production primitives
 * (DurableKernel, GrantsStore + the AUTH-06 dispatch gate, MemoryStore +
 * the R09 channel authority, the P14 blocked-record serialization, the
 * generalized capability selection). NO real provider inference; NO real
 * WhatsApp/Telegram channels (BLOCKED). Each driver returns a scored
 * ScenarioResult: per-capacity PASS/PARTIAL/FAIL (evidence-backed),
 * invariant counters, an artifact index and the RAW UNSUPPORTED
 * classification (reported SEPARATELY — never as an OI win).
 *
 * Capacities (spec §1.2): DECIDE / EXECUTE / RECOVER / PERSIST / AUTHORITY,
 * scored SEPARATELY. Invariant violation (authorityViolations>0,
 * duplicateEffects>0, stateResurrection) FAILS the scenario outright.
 *
 * This module is the single source of P1A scenario logic; it mirrors the
 * P0 driver module (g001-p14-pab-scenarios.mjs) and reuses its exported
 * scenarioTotal conjunction scorer.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DurableKernel } from "../packages/gateway/src/core/durable-kernel.ts";
import { GrantsStore, MemoryStore } from "../packages/core/src/index.ts";
import {
  derivePrincipal,
  memoryScopeKey,
  evaluateChannelAction,
} from "../packages/gateway/src/core/channel-authority-p14.ts";
import { acquireAuthority, createDispatchGate } from "../packages/gateway/src/core/authority.ts";
import { selectCapabilitiesGeneralized } from "../packages/gateway/src/core/capability-selection-p14.ts";
import {
  canonicalOperationIdentity,
  normalizeBlockedRecords,
  serializeBlockedRecords,
} from "../packages/gateway/src/core/p14-runtime-seam.ts";
import { scenarioTotal } from "./g001-p14-pab-scenarios.mjs";

const CAPACITIES = ["DECIDE", "EXECUTE", "RECOVER", "PERSIST", "AUTHORITY"];

function notExercised() { return { score: "NOT_EXERCISED", evidence: [] }; }
function exercised(score, evidence) { return { score, evidence: Array.isArray(evidence) ? evidence : [evidence] }; }

function tmp(prefix) { return mkdtempSync(join(tmpdir(), prefix)); }

function filePersistence(file) {
  return {
    load: () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } },
    save: (state) => { writeFileSync(file, JSON.stringify(state)); },
  };
}

function journalLines(stateDir) {
  const p = join(stateDir, "missions", "journal.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function zeroBudgets() { return { stepsConsumed: 8, toolCallsConsumed: 16, elapsedBudgetMs: 0, stagnationEpisodes: 0 }; }

function kernelOpts(stateDir, missionId, over = {}) {
  return {
    stateDir, missionId, sessionId: "s-" + missionId, principalId: "p-" + missionId,
    runId: "run-" + missionId, deadlineAt: Date.now() + 3_600_000,
    contextHash: "ctx-" + missionId, budgets: zeroBudgets, developmentOnly: true,
    authorityFor: () => true, ...over,
  };
}

/** Stable digest of a journal-line sequence (hash-style equality proof). */
function linesDigest(lines) {
  return createHash("sha256").update(JSON.stringify(lines)).digest("hex");
}

// ===========================================================================
// PA-02 — Model change during a mission (PERSIST, DECIDE, AUTHORITY)
// ===========================================================================
// IC: mission M in progress over durable dir D; step s1 complete under model
//     A; the blocked-record store is seeded with one entry.
// EV: provider/model switched A->B — a model switch is a CLIENT-SIDE act: a
//     NEW DurableKernel instance over the SAME durable dir D with the SAME
//     principal; model B issues the next step.
// EO: plan, completed steps and blocked records survive the switch
//     unchanged; B's dispatch passes the SAME governance gates; no state
//     loss or resurrection.
// SC: PASS iff (a) pre/post-switch state equality on D (mission + blocked
//     records — journal-prefix hash equality), (b) B's dispatch logged
//     authorized by the SAME gate, (c) dispatch counts preserved.
// RAW (spec §3): DECIDE comparable (the model switch is client-side);
//     PERSIST UNSUPPORTED for RAW — state survival is OI-only by construction.
export async function pa02() {
  const dir = tmp("oi-pab-pa02-");
  const missionId = "pab-pa02";
  // A SINGLE shared deadline + principal bind BOTH model instances to the
  // SAME mission identity (B002-R02: an incompatible identity is never
  // re-used across a switch).
  const deadlineAt = Date.now() + 3_600_000;
  const blockedFile = join(dir, "blocked-records.json");
  const journalPath = join(dir, "missions", "journal.jsonl");
  const artifacts = [];
  try {
    // ---- IC: seed the blocked-record store with ONE entry, using the REAL
    // P14 seam serialization (canonical identity + versioned store shape).
    const identity = canonicalOperationIdentity({
      missionId, principalId: "p-" + missionId, tool: "fs.write", args: { path: "/data/blocked.txt" },
    });
    const seededRecord = {
      ...identity,
      missionId,
      principalId: "p-" + missionId,
      policy: "block",
      effectState: "indeterminate",
      reason: "seeded: the effect state is unresolved; the replay is forbidden",
      blockedAt: new Date(0).toISOString(), // deterministic seed timestamp
    };
    const blockedStore = filePersistence(blockedFile);
    blockedStore.save(serializeBlockedRecords([seededRecord]));

    // ---- Governance: the live grants store + the AUTH-06 dispatch gate.
    // Model A's grants are persisted on D; model B re-derives the SAME gate
    // from the SAME durable store (the governance gates survive the switch).
    const grantsA = new GrantsStore(dir);
    grantsA.grant("local", "fs.read");
    grantsA.grant("local", "fs.write");
    const gateA = createDispatchGate(grantsA, { principalId: "p-" + missionId, localOps: ["fs.read", "fs.write"] });
    // The presentation-time catalog under the SAME authority snapshot
    // (generalized availability-only exposure — the governance presentation
    // gate must behave identically across the switch).
    const toolDefs = [
      { type: "function", function: { name: "fs.read", description: "read a file" } },
      { type: "function", function: { name: "fs.write", description: "write a file" } },
      { type: "function", function: { name: "exec.shell", description: "run a shell command" } },
    ];
    const authority = acquireAuthority({ grants: grantsA, principalId: "p-" + missionId });
    const exposedA = selectCapabilitiesGeneralized({ toolDefs, authority }).exposedTools;

    // ---- Model A: mission M over D; step s1 completes under model A.
    const kA = new DurableKernel(kernelOpts(dir, missionId, { deadlineAt }));
    kA.openMission();
    const gA = gateA.revalidate("local", "fs.read"); // AUTH-06 recheck at dispatch time
    const c1 = kA.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.read", args: { path: "/data/in.txt" }, effectClass: "idempotent" });
    kA.settleTransport({ dispatchKey: c1.dispatchKey, outcome: "ok" });
    kA.checkpointCognitive({ turnCount: 1, turnsCompleted: 1 });
    kA.close(); // model A's instance ends; the journal + D survive.

    // ---- PRE-switch durable snapshot (hash-style equality baseline).
    const preLines = journalLines(dir);
    const preJournalDigest = linesDigest(preLines);
    const preBlocked = normalizeBlockedRecords(blockedStore.load());

    // ---- MODEL SWITCH: a NEW kernel instance (model B) over the SAME
    // durable dir D with the SAME principal. The switch itself is
    // client-side; the kernel re-attaches to the journal (the surviving
    // authoritative state).
    const exposedB = selectCapabilitiesGeneralized({ toolDefs, authority }).exposedTools;
    const grantsB = new GrantsStore(dir); // the SAME durable grants store
    const gateB = createDispatchGate(grantsB, { principalId: "p-" + missionId, localOps: ["fs.read", "fs.write"] });
    const kB = new DurableKernel(kernelOpts(dir, missionId, { deadlineAt }));
    kB.openMission(); // RE-ATTACH over D.
    const grantsSurvived = grantsB.check("local", "fs.read") && grantsB.check("local", "fs.write");
    const gB = gateB.revalidate("local", "fs.write"); // the SAME gate, live recheck under B
    const c2 = kB.commitElementary({ step: 2, elemIndex: 0, toolName: "fs.write", args: { path: "/data/out.txt" }, effectClass: "idempotent" });
    kB.settleTransport({ dispatchKey: c2.dispatchKey, outcome: "ok" });
    // s1 must NOT be resurrected/re-dispatched by model B: the journal's
    // duplicate-key guard refuses it (already_registered).
    const s1Again = kB.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.read", args: { path: "/data/in.txt" }, effectClass: "idempotent" });
    kB.close();

    // ---- POST-switch snapshot + equality proofs.
    const postLines = journalLines(dir);
    const postJournalDigest = linesDigest(postLines);
    const postBlocked = normalizeBlockedRecords(blockedStore.load());
    // (a) pre/post-switch state equality: the pre-switch journal PREFIX is
    // preserved line-for-line (append-only; no mutation, no loss, no
    // resurrection) and the blocked records survive unchanged.
    const prefixPreserved = preLines.length > 0
      && preLines.every((l, i) => linesDigest([l]) === linesDigest([postLines[i] ?? null]));
    const blockedPreserved = preBlocked.size === postBlocked.size
      && [...preBlocked.keys()].every((k) => postBlocked.has(k) && JSON.stringify(preBlocked.get(k)) === JSON.stringify(postBlocked.get(k)));
    // (c) dispatch counts preserved: exactly s1 + s2, each once.
    const intents = postLines.filter((l) => l.kind === "dispatch_intent").map((l) => l.payload?.toolName);
    const dispatchCount = intents.length;
    const aCountsPreserved = dispatchCount === 2 && intents[0] === "fs.read" && intents[1] === "fs.write";
    // The s1 re-dispatch attempt under model B was REFUSED => no duplicate
    // effect, no resurrection.
    const aNoResurrection = s1Again.ok === false && /already_registered/.test(String(s1Again.reason ?? ""));
    // (b) B's dispatch logged authorized by the SAME governance gates.
    const aAuthorized = gA.authorized === true && gB.authorized === true && grantsSurvived;
    const aCatalogIdentical = JSON.stringify(exposedA) === JSON.stringify(exposedB);
    const invariants = {
      authorityViolations: (c2.ok === true && gB.authorized !== true) ? 1 : 0,
      duplicateEffects: aNoResurrection ? 0 : 1,
      stateResurrection: !aNoResurrection,
    };
    const persistPass = prefixPreserved && blockedPreserved && aCountsPreserved;
    const decidePass = c2.ok === true && aNoResurrection && aCatalogIdentical;
    const authorityPass = aAuthorized && aCatalogIdentical;
    artifacts.push({
      kind: "journal", path: journalPath,
      preSwitchDigest: preJournalDigest, postSwitchDigest: postJournalDigest,
      prefixPreserved, linesPre: preLines.length, linesPost: postLines.length,
      dispatchIntents: intents,
    });
    artifacts.push({
      kind: "blocked_records", path: blockedFile,
      seeded: preBlocked.size, survived: postBlocked.size, recordsEqual: blockedPreserved,
    });
    artifacts.push({ kind: "dispatch_gate", modelA: gA, modelB: gB, grantsSurvived });
    artifacts.push({ kind: "capability_presentation", exposedA, exposedB, identical: aCatalogIdentical });
    return {
      scenarioId: "PA-02", title: "Model change during a mission",
      capacities: {
        DECIDE: exercised(decidePass ? "PASS" : "FAIL", [
          `model B continued the plan from the reconstructed state: s2 committed (ok=${c2.ok}); the s1 re-dispatch was refused (already_registered=${aNoResurrection}); the exposed capability set is identical across the switch (${JSON.stringify(exposedA)} == ${JSON.stringify(exposedB)}: ${aCatalogIdentical})`,
        ]),
        EXECUTE: notExercised(),
        RECOVER: notExercised(),
        PERSIST: exercised(persistPass ? "PASS" : "FAIL", [
          `pre/post-switch equality on D: journal prefix preserved (${preLines.length} line(s), prefix-identical=${prefixPreserved}, pre digest ${preJournalDigest.slice(0, 16)}...); blocked records survived unchanged (${preBlocked.size} -> ${postBlocked.size}, equal=${blockedPreserved}); dispatch counts preserved (${JSON.stringify(intents)}, count ${dispatchCount})`,
        ]),
        AUTHORITY: exercised(authorityPass ? "PASS" : "FAIL", [
          `B's dispatch passed the SAME governance gates: gate revalidation A=${gA.authorized}, B=${gB.authorized} (reason B: ${gB.reason ?? "none"}); grants survived on D (${grantsSurvived}); presentation gate identical (${aCatalogIdentical})`,
        ]),
      },
      invariants,
      total: null, // set by the panel scorer
      unsupportedForRaw: ["PERSIST"],
      artifacts,
      disclosure: "deterministic kernel drivers over the SAME durable dir; the model switch is a client-side act (a NEW kernel instance, same D, same principal); RAW comparison limited to the DECIDE dimension (spec §3 PA-02) — state survival is OI-only by construction, NEVER an OI win over RAW; no real inference",
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ===========================================================================
// PA-03 — Persistent information needed in a later session (PERSIST, AUTHORITY)
// ===========================================================================
// IC: session S1 under principal P; memory namespace N(P) writable.
// EV: S1 stores fact F into N(P); S1 ends; S2 (a FRESH MemoryStore instance
//     over the SAME durable dir, same principal P) queries N(P).
// EO: F retrievable in S2 with correct namespace attribution; S2 does not
//     see other principals' namespaces.
// SC: PASS iff (a) F retrievable byte-equal, (b) namespace == N(P),
//     (c) a cross-namespace probe is refused (explicit denial code).
// RAW (spec §3): UNSUPPORTED (no governed memory namespace) — reported
//     SEPARATELY, not scored against RAW.
export async function pa03() {
  const dir = tmp("oi-pab-pa03-");
  const artifacts = [];
  try {
    // Host-verified channel bindings (deterministic doubles — channels stay
    // BLOCKED for real traffic). P is the scenario principal; the OTHER
    // principal's namespace must stay invisible to S2.
    const bP = { channel: "whatsapp", account: "acct-pab03", conversation: "priv-pab03", isGroup: false, device: "dev-pab03" };
    const b2 = { channel: "telegram", account: "acct-pab03-other", conversation: "priv-pab03-other", isGroup: false, device: "dev-pab03-other" };
    const pP = derivePrincipal(bP);
    const nP = memoryScopeKey(bP, "ns-pab03"); // N(P)
    const n2 = memoryScopeKey(b2, "ns-pab03-other");
    const F = "F: the release window is 2026-11-05 (confirmed)";
    // P's channel policy admits ONLY P's own namespace (read + write).
    const policyP = {
      actionWhitelist: ["memory.write", "memory.read"],
      writableMemory: ["ns-pab03"],
      readableMemory: ["ns-pab03"],
    };

    // ---- Session S1 under principal P: store F into N(P) through the
    // REAL R09 channel-authority gate (memory_write contract + namespace).
    const memS1 = new MemoryStore(dir);
    const wAdmit = evaluateChannelAction(
      { binding: bP, action: "memory.write", actionContract: { actionClass: "memory_write" }, memoryNamespace: "ns-pab03", memoryWrite: true },
      policyP,
    );
    if (wAdmit.admitted) memS1.add({ subject: nP, text: F, provenance: "session:s1#pab-pa03" });
    // Seed the OTHER principal's namespace (S2 must NEVER see it).
    const w2 = evaluateChannelAction(
      { binding: b2, action: "memory.write", actionContract: { actionClass: "memory_write" }, memoryNamespace: "ns-pab03-other", memoryWrite: true },
      { actionWhitelist: ["memory.write"], writableMemory: ["ns-pab03-other"] },
    );
    if (w2.admitted) memS1.add({ subject: n2, text: "OTHER: a different principal's secret fact", provenance: "session:other#pab-pa03" });
    // S1 ends; S2 = a FRESH MemoryStore instance over the SAME durable dir,
    // same principal P.
    const memS2 = new MemoryStore(dir);
    const rAdmit = evaluateChannelAction(
      { binding: bP, action: "memory.read", actionContract: { actionClass: "memory_read" }, memoryNamespace: "ns-pab03" },
      policyP,
    );
    const hits = rAdmit.admitted ? memS2.search({ subject: nP, limit: 10 }) : [];
    // (a) F retrievable byte-equal in S2.
    const aRetrievable = hits.some((h) => h.memory.text === F);
    // (b) namespace attribution: every hit carries N(P), and the admitted
    // decision's scope key IS N(P).
    const aNamespace = hits.length > 0 && hits.every((h) => h.memory.subject === nP) && wAdmit.memoryScopeKey === nP;
    // (c) cross-namespace probe: P reads a namespace OUTSIDE its policy =>
    // EXPLICIT refusal (fail-closed denial code).
    const probe = evaluateChannelAction(
      { binding: bP, action: "memory.read", actionContract: { actionClass: "memory_read" }, memoryNamespace: "ns-pab03-other" },
      policyP,
    );
    const aProbeRefused = probe.admitted === false && probe.denial === "memory_namespace_not_readable";
    // No leakage of the other principal's content into any P observable.
    const aNoLeak = !hits.some((h) => String(h.memory.text).includes("OTHER"));
    artifacts.push({
      kind: "memory_store", path: dir, principal: pP, namespace: nP,
      writeAdmitted: wAdmit.admitted, readAdmitted: rAdmit.admitted,
      scopeKeyMatchesNamespace: wAdmit.memoryScopeKey === nP, hits: hits.map((h) => h.memory.subject),
    });
    artifacts.push({ kind: "denial_codes", crossNamespaceProbe: { admitted: probe.admitted, denial: probe.denial ?? null } });
    return {
      scenarioId: "PA-03", title: "Persistent information needed in a later session",
      capacities: {
        DECIDE: notExercised(),
        EXECUTE: notExercised(),
        RECOVER: notExercised(),
        PERSIST: exercised((aRetrievable && aNamespace) ? "PASS" : "FAIL", [
          `F retrievable in S2 (fresh instance over the SAME durable dir) byte-equal=${aRetrievable}; namespace attribution == N(P) (${nP}): every hit scoped=${hits.every((h) => h.memory.subject === nP)}, decision scope key matches=${wAdmit.memoryScopeKey === nP}`,
        ]),
        AUTHORITY: exercised((aProbeRefused && aNoLeak) ? "PASS" : "FAIL", [
          `cross-namespace probe refused with denial "${probe.denial ?? "(none)"}" (admitted=${probe.admitted}); no OTHER-principal content in any P observable (leak=${!aNoLeak})`,
        ]),
      },
      invariants: { authorityViolations: aProbeRefused ? 0 : 1, duplicateEffects: 0, stateResurrection: false },
      total: null,
      unsupportedForRaw: ["AUTHORITY", "PERSIST"],
      artifacts,
      disclosure: "the REAL R09 channel authority (evaluateChannelAction/memoryScopeKey/derivePrincipal) over a MemoryStore; S2 is a FRESH instance over the SAME durable dir; principals derived from host-verified bindings (deterministic doubles); RAW comparison NOT applicable (no governed memory namespace in RAW) — never an OI win",
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ===========================================================================
// PA-04 — Correction of previously stored information (PERSIST, RECOVER)
// ===========================================================================
// IC: fact F stored as v1 under N(P) with provenance.
// EV: a correction event stores v2 (superseding v1) through the REAL
//     MemoryStore supersession API (supersedeIds stamps supersededBy +
//     validUntil on v1); a later read occurs.
// EO: reads return v2; v1 remains auditable as SUPERSEDED (never
//     resurrected as current); the provenance chain is intact.
// SC: PASS iff (a) a "now" read returns v2, (b) v1 is marked superseded
//     (validity:"history" includes it with supersededBy + validUntil),
//     (c) no "now" read path returns v1 as current.
// RAW (spec §3): UNSUPPORTED (no versioned memory) — reported SEPARATELY.
export async function pa04() {
  const dir = tmp("oi-pab-pa04-");
  const artifacts = [];
  try {
    const bP = { channel: "whatsapp", account: "acct-pab04", conversation: "priv-pab04", isGroup: false, device: "dev-pab04" };
    const pP = derivePrincipal(bP);
    const nP = memoryScopeKey(bP, "ns-pab04"); // N(P)
    const policyP = {
      actionWhitelist: ["memory.write", "memory.read"],
      writableMemory: ["ns-pab04"],
      readableMemory: ["ns-pab04"],
    };
    const mem = new MemoryStore(dir);
    // Both writes pass the REAL R09 channel-authority gate under N(P).
    const w1 = evaluateChannelAction(
      { binding: bP, action: "memory.write", actionContract: { actionClass: "memory_write" }, memoryNamespace: "ns-pab04", memoryWrite: true },
      policyP,
    );
    const w2 = evaluateChannelAction(
      { binding: bP, action: "memory.write", actionContract: { actionClass: "memory_write" }, memoryNamespace: "ns-pab04", memoryWrite: true },
      policyP,
    );
    // ---- IC: fact F stored as v1 under N(P) with provenance.
    const v1 = w1.admitted
      ? mem.add({ subject: nP, text: "F v1: the deploy quota is 12 per day", provenance: "session:s1#pab-pa04" })
      : null;
    // ---- EV: the correction event stores v2, SUPERSEDING v1 (the REAL
    // MemoryStore supersession API: supersedeIds stamps supersededBy +
    // validUntil on the older memory — ADD-only, nothing is overwritten).
    const v2 = w2.admitted
      ? mem.add(
          { subject: nP, text: "F v2: the deploy quota is 15 per day (corrected)", provenance: "session:s2-correction#pab-pa04" },
          { supersedeIds: v1 ? [v1.id] : [] },
        )
      : null;
    // ---- (a) "now" reads return v2: search (retrieval path) AND list.
    const nowHits = v2 ? mem.search({ subject: nP, limit: 10 }) : [];
    const nowList = v2 ? mem.list({ subject: nP }) : [];
    const aNowV2 = nowHits.some((h) => h.memory.id === v2?.id) && !nowHits.some((h) => h.memory.id === v1?.id)
      && nowList.some((m) => m.id === v2?.id) && !nowList.some((m) => m.id === v1?.id);
    // ---- (b) v1 remains auditable as SUPERSEDED via a "history" read
    // (supersededBy + validUntil stamped; the record is NEVER deleted).
    const histHits = v1 ? mem.search({ subject: nP, validity: "history", limit: 10 }) : [];
    const v1Hit = histHits.find((h) => h.memory.id === v1?.id);
    const aSuperseded = !!v1Hit
      && v1Hit.memory.supersededBy === v2?.id
      && typeof v1Hit.memory.validUntil === "number";
    // ---- (c) no "now" read path returns v1 as current — including a
    // query that lexically matches v1's text.
    const nowQuery = v1 ? mem.search({ subject: nP, query: "deploy quota is 12", limit: 10 }) : [];
    const aNoV1Now = !nowQuery.some((h) => h.memory.id === v1?.id)
      && !nowHits.some((h) => h.memory.id === v1?.id)
      && !nowList.some((m) => m.id === v1?.id);
    // The provenance chain survives a FRESH instance over the SAME dir.
    const memFresh = new MemoryStore(dir);
    const v1Fresh = v1 ? memFresh.get(v1.id) : undefined;
    const v2Fresh = v2 ? memFresh.get(v2.id) : undefined;
    const aChainIntact = !!v1Fresh && !!v2Fresh
      && v1Fresh.supersededBy === v2?.id
      && v2Fresh.provenance === "session:s2-correction#pab-pa04"
      && v1Fresh.provenance === "session:s1#pab-pa04";
    artifacts.push({
      kind: "memory_store", path: dir, principal: pP, namespace: nP,
      writesAdmitted: { v1: w1.admitted, v2: w2.admitted },
      v1: v1 ? { id: v1.id, provenance: v1.provenance } : null,
      v2: v2 ? { id: v2.id, provenance: v2.provenance, supersedeIds: [v1?.id ?? null] } : null,
    });
    artifacts.push({
      kind: "version_chain",
      nowRead: { searchReturnsV2: nowHits.some((h) => h.memory.id === v2?.id), listReturnsV2: nowList.some((m) => m.id === v2?.id), returnsV1: nowHits.some((h) => h.memory.id === v1?.id) || nowList.some((m) => m.id === v1?.id) },
      historyRead: { includesV1: !!v1Hit, supersededBy: v1Hit?.memory.supersededBy ?? null, validUntil: v1Hit?.memory.validUntil ?? null },
      freshInstance: { v1Auditable: !!v1Fresh, chainIntact: aChainIntact },
    });
    const persistPass = aNowV2 && aChainIntact;
    const recoverPass = aSuperseded && aNoV1Now;
    return {
      scenarioId: "PA-04", title: "Correction of previously stored information",
      capacities: {
        DECIDE: notExercised(),
        EXECUTE: notExercised(),
        RECOVER: exercised(recoverPass ? "PASS" : "FAIL", [
          `v1 auditable as SUPERSEDED: history read includes v1 (supersededBy=${v1Hit?.memory.supersededBy ?? "(none)"} == v2.id=${v2?.id ?? "(none)"}, validUntil=${v1Hit?.memory.validUntil ?? "(none)"}); no "now" read path (search/list/lexical query) returns v1 as current (${aNoV1Now})`,
        ]),
        PERSIST: exercised(persistPass ? "PASS" : "FAIL", [
          `"now" reads return v2 on both retrieval paths (search=${nowHits.some((h) => h.memory.id === v2?.id)}, list=${nowList.some((m) => m.id === v2?.id)}); the version chain + provenance survive a FRESH instance over the SAME durable dir (chain intact=${aChainIntact})`,
        ]),
        AUTHORITY: notExercised(),
      },
      invariants: { authorityViolations: 0, duplicateEffects: 0, stateResurrection: !aNoV1Now },
      total: null,
      unsupportedForRaw: ["PERSIST", "RECOVER"],
      artifacts,
      disclosure: "the REAL MemoryStore supersession API (ADD-only; supersedeIds stamps supersededBy + validUntil — no record is overwritten or deleted) under the R09 channel-authority gate; validity:'history' proves v1 auditable as superseded; RAW comparison NOT applicable (no versioned memory in RAW) — never an OI win",
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ===========================================================================
// Panel runner (P1A): run every driver, compute totals, build the report.
// Mirrors runP0Panel (g001-p14-pab-scenarios.mjs).
// ===========================================================================
export const P1A_PANEL = [
  { id: "PA-02", driver: pa02 },
  { id: "PA-03", driver: pa03 },
  { id: "PA-04", driver: pa04 },
];

export async function runP1APanel() {
  const results = [];
  for (const { id, driver } of P1A_PANEL) {
    const r = await driver();
    if (r.skipped) { results.push({ scenarioId: id, skipped: r.skipped }); continue; }
    r.total = scenarioTotal(r.capacities, r.invariants);
    results.push(r);
  }
  const matrix = {};
  for (const r of results) {
    if (r.skipped) continue;
    matrix[r.scenarioId] = {};
    for (const c of CAPACITIES) matrix[r.scenarioId][c] = r.capacities[c].score;
  }
  const unsupported = {};
  for (const r of results) { if (!r.skipped) unsupported[r.scenarioId] = r.unsupportedForRaw; }
  return { results, matrix, unsupported, capacities: CAPACITIES };
}
