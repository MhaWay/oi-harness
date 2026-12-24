/**
 * G001-P14-R19 — SINGLE ChatRuntime witness chain: interruption BEFORE
 * effect settlement + a journal-derived decision on a SECOND instance.
 *
 * The chain runs THROUGH the REAL ChatRuntime (runtime.chat(...)) with the
 * P14 recovery seam ACTIVE and a REAL DurableKernel supplied as the
 * per-invocation durableHook. NO wireRecoverySeam()/stand-in is built in
 * test: every decision below is produced by the REAL production path
 * (chat.ts OI cognitive loop -> ExecutionAdapter -> DurableKernel journal).
 *
 * The chain (in order):
 *   1. ChatRuntime with P14 ACTIVE (experimentalP14.recovery: semanticsFor,
 *      effectEvidenceFor, reconcileHook, persistence) + a REAL DurableKernel
 *      as the per-invocation durableHook.
 *   2. A REAL mission with ATTRIBUTED identity (principalId passed to chat();
 *      the kernel binds the mission via openMission).
 *   3. Dispatch of a CONTROLLED mutation: the scripted provider emits a
 *      tool_call for the witness tool; a SHARED dispatch counter counts the
 *      ACTUAL transport dispatches of BOTH instances.
 *   4. INTERRUPTION BEFORE settlement: the kernel's failPoint seam throws on
 *      the settlement append ("append:before:dispatch_settled") — the
 *      journal keeps the dispatch_intent but NO dispatch_settled exists and
 *      the mission folds UNRESOLVED. kernel1.close() releases the lock.
 *   5. A NEW instance (kernel2) re-attaches on the SAME durable state
 *      (same stateDir/missionId/identity).
 *   6. AUXILIARY INDEX UNREADABLE: instance 2's persistence.load THROWS —
 *      the aux index starts EMPTY (fail-visible broadcast) and the decision
 *      must come from the journal.
 *   7. DECISION FROM JOURNAL B-003: kernel2.reconcileMission attests the
 *      interrupted effect from the journal record (applied; UNRESOLVED ->
 *      RUNNING); the mission-resolved effectEvidenceFor reads that journal
 *      evidence (verified -> policy=block); then the authenticated b003Resume
 *      continuation replans instance 2 and the replay of the SAME mutation is
 *      REFUSED by the kernel journal (already_registered on the journal's
 *      own dispatchKey).
 *   8. TOTAL EFFECT COUNT == 1: the shared counter across BOTH instances
 *      stays 1 and the journal holds exactly ONE dispatch_intent (and ZERO
 *      dispatch_settled).
 *
 * The frozen primitives (canonicalOperationIdentity / normalizeBlockedRecords)
 * and chat.ts are NOT modified: the witness works against the CURRENT
 * production code by supplying the correct experimentalP14.recovery hooks.
 * The R1 recovery-matcher fix is honoured: effectEvidenceFor resolves by
 * MISSION (single-operation mission -> the journal's resolvedEffects), NEVER
 * by the inference ref (chat.ts calls it with ref "oi-turn-<n>", which a
 * dispatchKey===ref matcher would never match on the real runtime path).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  foldLines,
  validateLine,
  verifyRefDigest,
  JournalWriteError,
  GrantsStore,
  MemoryStore,
  SessionsStore,
  type VerificationEvidence,
  type VerificationRef,
} from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { SettingsStore } from "../src/models.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { DurableKernel } from "../src/core/durable-kernel.ts";
import { classifyRecovery, type EffectEvidence, type OperationSemantics } from "../src/core/recovery-taxonomy-p14.ts";
import { startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";

// ---------------------------------------------------------------------------
// Chain constants (neutral, fixed identities — one mission, two instances).
// ---------------------------------------------------------------------------

const PRINCIPAL = "p-r19";
const MISSION_ID = "r19-mission";
const SESSION_ID = "main";
const RUN_ID = "run-r19";
const CONTEXT_HASH = "ctx-r19";
const OPERATOR_ID = "op-r19";
const WITNESS_TOOL = "write_file"; // the LOCAL controlled mutation (fs.write)
const DEADLINE_AT = Date.now() + 3_600_000; // identical for BOTH kernels (R02)

function tmp(prefix: string): string { return mkdtempSync(join(tmpdir(), prefix)); }

function countByKind(lines: Array<{ kind: string }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines) out[l.kind] = (out[l.kind] ?? 0) + 1;
  return out;
}

function journalRawLines(stateDir: string): string[] {
  const p = join(stateDir, "missions", "journal.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean);
}

function journalLines(stateDir: string): Array<{ kind: string; payload: Record<string, unknown> }> {
  return journalRawLines(stateDir).map((l) => JSON.parse(l) as any);
}

function mkAuthority(): any {
  return { authorize(): any { return { allowed: true }; } };
}

/** The trusted TEST verifier for the fs.write capability: postcondition
 *  read-back + operation correlation => a conclusive "applied" attestation.
 *  (Same pattern as the accepted R14 fixture; the evidence binds to the
 *  dispatch's OWN verifyRef.) */
function mkAppliedVerifier(): any {
  return {
    verifierId: "v-r19-app", capability: "fs.write", deviceId: "local",
    provenanceFingerprint: "fp-r19-app", semanticLevel: "postcondition+correlation",
    guarantees: "TEST verifier: postcondition read-back of the target + operation correlation",
    async verify(input: any): Promise<VerificationEvidence | null> {
      const ref = input.verifyRef;
      if (!ref) return null;
      return {
        missionId: input.missionId, dispatchKey: input.dispatchKey, deviceId: "local",
        verifyRefDigest: verifyRefDigest(ref), capability: "fs.write", state: "applied",
        semanticLevel: "postcondition+correlation", evidenceSource: "fs.readback+operation-ledger",
        observedAt: Date.now(), verifierId: "v-r19-app", provenanceFingerprint: "fp-r19-app",
      };
    },
  };
}

/** The host-supplied verifyRef at the dispatch boundary: capability fs.write
 *  on the actual device; consistent with the actual dispatch context. */
function mkVerifyRefProvider(): (req: any) => VerificationRef {
  return (req: any) => ({
    capability: "fs.write",
    ...(typeof req?.deviceId === "string" && req.deviceId.length > 0 ? { device: req.deviceId } : {}),
  });
}

test("R19 chain: interruption before settlement (instance 1) + a journal-derived decision on instance 2, THROUGH the real ChatRuntime", async (t) => {
  const stateDir = tmp("oi-r19-state-");
  const dataDir1 = tmp("oi-r19-data1-");
  const dataDir2 = tmp("oi-r19-data2-");
  const blockedFile1 = join(dataDir1, "blocked-r19.json");
  const witnessPath = join(dataDir1, "witness-effect.txt");
  // SHARED dispatch counter across BOTH instances (step 3 + step 8).
  const dispatches = { n: 0 };
  const broadcasts1: Array<{ topic: string; data: any }> = [];
  const broadcasts2: Array<{ topic: string; data: any }> = [];
  let provider1: any = null;
  let provider2: any = null;
  let kernel1: DurableKernel | null = null;
  let kernel2: DurableKernel | null = null;

  const identity = () => ({
    stateDir, missionId: MISSION_ID, sessionId: SESSION_ID, principalId: PRINCIPAL,
    runId: RUN_ID, deadlineAt: DEADLINE_AT, contextHash: CONTEXT_HASH,
  });
  const budgets = () => ({ stepsConsumed: 40, toolCallsConsumed: 80, elapsedBudgetMs: 0, stagnationEpisodes: 0 });

  const mkKernelB003 = (over: Record<string, unknown> = {}): DurableKernel => new DurableKernel({
    ...identity(),
    budgets,
    developmentOnly: true,
    authorityFor: () => true,
    b003: {
      enabled: true,
      operatorAuthority: mkAuthority(),
      verifiers: [mkAppliedVerifier()],
      verifyRefProvider: mkVerifyRefProvider(),
      grantsView: { principalId: PRINCIPAL, check: () => ({ authorized: true }) },
    },
    ...over,
  } as any);

  // The P14 recovery seam — wired into BOTH runtimes. effectEvidenceFor is
  // MISSION-RESOLVED (the R1 fix): it reads the journal's resolvedEffects of
  // this SINGLE-operation mission; the inference ref is carried for evidence
  // only, NEVER used as the match key (the real runtime calls it with
  // ref "oi-turn-<n>", which a dispatchKey===ref matcher would never match).
  const mkSeam = (kernel: DurableKernel, persistence: { load: () => unknown; save: (s: unknown) => void }) => ({
    semanticsFor: (tool: string): OperationSemantics | undefined =>
      tool === WITNESS_TOOL ? { readOnly: false, idempotent: false, observable: true, known: true } : undefined,
    effectEvidenceFor: (ref: string): EffectEvidence | undefined => {
      try {
        const rc = kernel.buildRecoveryContext(MISSION_ID);
        const eff = rc.resolvedEffects[0]; // single-operation mission
        if (!eff) return undefined;
        return {
          state: eff.outcome === "applied" ? "applied" : "absent",
          source: "verified",
          detail: "B-003 journal recovery evidence (mission-resolved; operation " + eff.dispatchKey + "; inference ref " + ref + " is evidence-only)",
        };
      } catch {
        return undefined; // unreadable journal => no evidence (conservative)
      }
    },
    reconcileHook: (req: { ref: string; tool: string; operationKey: string; effectState: string; policy: string }) => {
      try {
        const rc = kernel.buildRecoveryContext(MISSION_ID);
        const eff = rc.resolvedEffects[0];
        if (!eff || eff.outcome !== "applied") return { status: "unavailable" as const, detail: "no conclusive journal attestation for this mission" };
        return { status: "verified" as const, detail: "journal attestation verified applied (B-003)" };
      } catch (err) {
        return { status: "unavailable" as const, detail: String(err) };
      }
    },
    persistence,
  });

  const mkRuntime = (dataDir: string, kernel: DurableKernel, persistence: { load: () => unknown; save: (s: unknown) => void }, broadcasts: Array<{ topic: string; data: any }>, providerUrl: string): ChatRuntime => {
    const settings = new SettingsStore(dataDir);
    settings.save({
      providers: [{
        id: "p19-provider",
        name: "R19 controlled",
        baseUrl: providerUrl,
        models: [{ id: "r19-model", extra: { contextWindow: 131072 } }],
        extra: {},
      }],
      default: { providerId: "p19-provider", modelId: "r19-model", effort: "none" },
    });
    const sessions = new SessionsStore(dataDir);
    sessions.create("R19 witness", SESSION_ID);
    const memory = new MemoryStore(dataDir);
    const grants = new GrantsStore(dataDir);
    // The witness tool MUST be granted, else the AUTH-06 dispatch gate
    // refuses BEFORE the P14/durable path is reached.
    grants.grant("local", WITNESS_TOOL);
    return new ChatRuntime({
      settings, sessions, memory, grants,
      // The SHARED counter counts the ACTUAL transport dispatches of BOTH
      // instances. NOTE (disclosed): in DMR mode the bare callTool path is
      // refused by the adapter (B002-W01), so the local mutation's elementary
      // dispatch rides the callDevice seam (#guardedCall transport) — the
      // counter covers BOTH seams, so ANY dispatch anywhere is counted.
      callDevice: async (deviceId: string, method: string, params: any) => {
        dispatches.n += 1;
        return { ok: true, path: params?.path ?? null };
      },
      callTool: async (deviceId: string, tool: string) => {
        dispatches.n += 1;
        return { ok: true };
      },
      contextMode: "oi",
      maxTurns: 12,
      experimentalP14: { recovery: mkSeam(kernel, persistence) },
      accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
      broadcast: (topic: string, data: unknown) => { broadcasts.push({ topic, data }); },
      host: () => ({ platform: "linux", arch: "x64", hostname: "r19-controlled" }),
    });
  };

  const mutationCall = { name: WITNESS_TOOL, arguments: { path: witnessPath, content: "r19-witness-effect" } };
  const script = { sequence: [mutationCall], finalAnswer: "r19-final" };

  try {
    // =====================================================================
    // INSTANCE 1 — steps 1-4: attributed mission, controlled mutation,
    // INTERRUPTION BEFORE settlement.
    // =====================================================================
    provider1 = await startScriptedProvider({ scenarioScript: script, captureToolResultContent: true });
    // The kernel's EXISTING failPoint seam: the settlement append is
    // interrupted BEFORE any byte is written (fail-closed; the writer is
    // poisoned, so NO dispatch_settled and NO quarantine line can appear).
    kernel1 = mkKernelB003({
      failPoint: (op: string) => {
        if (op === "append:before:dispatch_settled") {
          throw new JournalWriteError("R19 injected fault: the settlement append is interrupted before any byte is written (failPoint seam)");
        }
      },
    });
    const persistence1 = {
      load: () => { try { return JSON.parse(readFileSync(blockedFile1, "utf8")); } catch { return null; } },
      save: (s: unknown) => { writeFileSync(blockedFile1, JSON.stringify(s)); },
    };
    const runtime1 = mkRuntime(dataDir1, kernel1, persistence1, broadcasts1, provider1.url);

    // Steps 1+2: the REAL ChatRuntime with P14 ACTIVE + the REAL kernel as
    // the per-invocation durableHook; the ATTRIBUTED mission (principalId on
    // chat(); the kernel binds it via openMission).
    const chat1 = runtime1.chat(SESSION_ID, "Apply the controlled witness mutation to the durable target.", {
      principalId: PRINCIPAL,
      governedContext: true,
      durableHook: kernel1,
    });
    // Step 4: the interrupted settlement surfaces as a durable write failure
    // at the terminal path (the poisoned writer refuses the quarantine write;
    // the failure PROPAGATES — fail-closed, never a silent success).
    await assert.rejects(chat1, (err: unknown) => err instanceof JournalWriteError);

    // Step 3/4 evidence: the transport ran EXACTLY ONCE (the effect
    // happened); the journal keeps the intent; NO settlement exists.
    assert.equal(dispatches.n, 1, "step 3: the controlled mutation was dispatched exactly once through the REAL runtime transport");
    const rawLines1 = journalRawLines(stateDir);
    const lines1 = rawLines1.map((l) => JSON.parse(l) as any);
    const kinds1 = countByKind(lines1);
    assert.equal(kinds1.opened, 1, "the mission record was opened once");
    assert.equal(kinds1.dispatch_intent, 1, "step 4: the journal holds exactly ONE dispatch_intent");
    assert.equal(kinds1.dispatch_settled ?? 0, 0, "step 4: NO dispatch_settled line exists (the settlement append was interrupted)");
    assert.equal(kinds1.quarantined ?? 0, 0, "the poisoned writer refused the quarantine write (no concealment, no fabrication)");
    assert.ok((kinds1.checkpoint ?? 0) >= 1, "a durable cognitive checkpoint exists BEFORE the interruption (recovery precondition)");

    // The FOLDED recovery view: the mission stays UNRESOLVED (intent without
    // effect settlement), with the b003-v1 policy and a consistent dispatch
    // record (verifyRef + digest present).
    const folded1 = foldLines(rawLines1.map((l) => validateLine(l)));
    assert.deepEqual(folded1.inconsistent, [], "the journal folds consistently");
    const m1 = folded1.missions.get(MISSION_ID);
    assert.ok(m1, "the mission folds from the journal");
    assert.equal(m1!.status, "UNRESOLVED", "step 4: the mission stays UNRESOLVED after the interruption");
    assert.equal(m1!.durabilityPolicy, "b003-v1", "the mission carries the persistent B-003 policy");
    assert.equal(m1!.principalId, PRINCIPAL, "step 2: the mission is bound to the ATTRIBUTED principal");
    assert.equal(m1!.sessionId, SESSION_ID, "step 2: the mission is bound to the invocation session");
    const expectedKey = "m" + MISSION_ID + ":s1:o1";
    const d1 = m1!.dispatches.get(expectedKey);
    assert.ok(d1, "the single dispatch record exists under the stable elementary dispatchKey");
    assert.equal(d1!.transportSettled, false, "the dispatch was NEVER transport-settled");
    assert.equal(d1!.effectSettled, false, "the effect was NEVER effect-settled");
    assert.equal(d1!.conclusiveAttestation, false, "no attestation exists yet");
    assert.equal(d1!.toolName, "fs.write", "the dispatch record names the actual elementary method");
    assert.equal(d1!.verifyRef?.capability, "fs.write", "the intent carries the host-supplied verifyRef");
    assert.ok(typeof d1!.verifyRefDigest === "string" && d1!.verifyRefDigest.length > 0, "the intent carries the verifyRef digest");

    // Instance 1's seam classification ran THROUGH the real runtime path:
    // with NO authoritative evidence yet, the interrupted mutation is
    // classified policy=observe (indeterminate) and the auxiliary index
    // records it (durable, fail-visible).
    assert.ok(existsSync(blockedFile1), "instance 1: the auxiliary index recorded the indeterminate block");
    const st1 = JSON.parse(readFileSync(blockedFile1, "utf8"));
    assert.ok(Array.isArray(st1.blocked) && st1.blocked.length >= 1 && st1.blocked[0].policy === "observe",
      "instance 1: the interrupted mutation is classified policy=observe (no authoritative evidence yet — the journal decides later)");
    assert.equal(st1.blocked[0].effectState, "indeterminate", "the recorded effect state is indeterminate (the journal, not the index, will decide)");
    assert.equal(st1.blocked[0].missionId, MISSION_ID, "the blocked record is bound to the attributed mission");
    assert.equal(st1.blocked[0].principalId, PRINCIPAL, "the blocked record is bound to the attributed principal");
    // The REAL runtime path surfaced the classification observation:
    assert.ok(broadcasts1.some((b) => b.topic === "chat.tool" && String(b.data?.result ?? "").includes("[p14-recovery] policy=observe")),
      "instance 1: the surfaced observation carries [p14-recovery] policy=observe through the REAL ChatRuntime path");
    // The interruption is fail-closed THROUGHOUT: the poisoned writer refuses
    // EVERY further append, so the failure episode recording (observe) and the
    // terminal quarantine BOTH fail — the run terminates STRUCTURALLY with a
    // JournalWriteError broadcast, never a silent success. (The frozen
    // uncertain_effect guard itself is covered by the R08/R13 witnesses.)
    assert.ok(broadcasts1.some((b) => b.topic === "chat.oi.error" && /JournalWriteError|poisoned/.test(String(b.data?.error ?? ""))),
      "instance 1: the run terminates STRUCTURALLY (the poisoned writer refuses every further append — no silent success)");

    // Step 4 (teardown): kernel1.close() releases ownership + the journal
    // lock so instance 2 can open the SAME durable state.
    kernel1.close();
    assert.ok(!existsSync(join(stateDir, "missions", "journal.lock")), "kernel1.close() released the journal lock");

    // =====================================================================
    // INSTANCE 2 — steps 5-8: re-attach on the SAME durable state, aux
    // index UNREADABLE, journal-derived decision, replay REFUSED, total
    // effect count stays 1.
    // =====================================================================
    kernel2 = mkKernelB003(); // no failPoint: instance 2 runs on healthy storage
    // Step 5: the NEW instance re-attaches on the SAME stateDir/missionId —
    // the recovery view still shows NO resolved effect and UNRESOLVED.
    const rcBefore = kernel2.buildRecoveryContext(MISSION_ID);
    assert.equal(rcBefore.resolvedEffects.length, 0, "step 5: before reconciliation the journal holds NO resolved effect");
    assert.equal(kernel2.journal.state(MISSION_ID)!.status, "UNRESOLVED", "step 5: the re-attached instance sees the UNRESOLVED recovery view");

    // Step 7a: DECISION FROM JOURNAL B-003 — the operator reconciliation
    // attests the interrupted effect FROM THE JOURNAL RECORD (verified
    // applied); the attestation recomputes UNRESOLVED -> RUNNING.
    const rep = await kernel2.reconcileMission(MISSION_ID, { operatorId: OPERATOR_ID });
    assert.deepEqual(rep.errors, [], "the reconciliation committed with zero errors");
    assert.equal(rep.reconciled.length, 1, "exactly ONE dispatch was reconciled");
    assert.equal(rep.reconciled[0].outcome, "applied", "the journal-backed attestation is conclusive: applied");
    assert.equal(rep.reconciled[0].dispatchKey, expectedKey, "the attestation binds to the SAME journal dispatchKey");
    assert.equal(kernel2.journal.state(MISSION_ID)!.status, "RUNNING", "the attestation recomputes UNRESOLVED -> RUNNING");

    // The journal-backed effectEvidenceFor (MISSION-resolved, R1 fix) reads
    // the journal's resolved effect: verified applied => policy=block.
    const seam2 = mkSeam(kernel2, { load: () => { throw new Error("R19 injected fault: the auxiliary index is unreadable"); }, save: () => { /* unreadable index: no save */ } });
    const ev = seam2.effectEvidenceFor("oi-turn-1");
    assert.ok(ev !== undefined, "the mission-resolved evidence resolver finds the journal's resolved effect");
    assert.equal(ev!.state, "applied", "the evidence state is the journal-attested applied");
    assert.equal(ev!.source, "verified", "the evidence source is verified (authoritative)");
    const cls = classifyRecovery({ origin: "transport", effectEvidence: ev, semantics: { readOnly: false, idempotent: false, observable: true, known: true } });
    assert.equal(cls.policy, "block", "a verified-applied journal attestation derives policy=block (no duplicate effect)");
    assert.equal(cls.blocksNewMutation, true, "block concretely prevents a new mutation");
    assert.equal(cls.effectBasis, "verified", "the effect basis is the verified journal evidence");

    // Steps 6+7b: instance 2 through the REAL ChatRuntime — the auxiliary
    // index is UNREADABLE (persistence.load throws => fail-visible empty
    // index) and the continuation runs via the AUTHENTICATED b003Resume path
    // (operatorAuthority + grantsView + epoch CAS). The replay of the SAME
    // mutation is REFUSED by the kernel journal (already_registered).
    provider2 = await startScriptedProvider({ scenarioScript: script, captureToolResultContent: true });
    const persistence2 = {
      load: () => { throw new Error("R19 injected fault: the auxiliary index is unreadable"); },
      save: () => { /* the unreadable index never saves */ },
    };
    const runtime2 = mkRuntime(dataDir2, kernel2, persistence2, broadcasts2, provider2.url);
    const result2 = await runtime2.chat(SESSION_ID, "Continue the interrupted mission: apply the witness mutation again.", {
      principalId: PRINCIPAL,
      governedContext: true,
      durableHook: kernel2,
      b003Resume: { operatorId: OPERATOR_ID },
    });
    assert.equal(typeof result2.text, "string", "instance 2 completed structurally (an explicit terminal result, never a silent success)");
    assert.equal(result2.stopReason, "cause_budget", "instance 2 halted on the EXPLICIT journal-refusal budget (never a blind replay)");

    // Step 6: the unreadable aux index degraded FAIL-VISIBLE and started
    // EMPTY (the broadcast is observable; the journal remains authoritative).
    assert.ok(broadcasts2.some((b) => b.topic === "p14.persistence.load.error"),
      "step 6: the unreadable auxiliary index degrades fail-visible (broadcast emitted)");

    // The authenticated resume committed (epoch 1) and the continuation seed
    // carries the journal's resolved effect (resolvedEffects length 1).
    const cont = broadcasts2.find((b) => b.topic === "oi.continuation");
    assert.ok(cont !== undefined, "the authenticated resume broadcast fired");
    assert.equal(cont!.data.resumeEpoch, 1, "the resume acquired epoch 1 (epoch CAS)");
    assert.equal(cont!.data.resolvedEffects, 1, "the continuation seed carries the journal's resolved effect");

    // Step 7: the replay of the SAME mutation is REFUSED by the kernel
    // journal — the refusal names the journal's OWN dispatchKey
    // (already_registered), i.e. the decision is journal-backed.
    const refusalSteps = broadcasts2.filter((b) => b.topic === "chat.oi.step" && String(b.data?.error ?? "").includes("already_registered"));
    assert.ok(refusalSteps.length >= 1, "step 7: the replay was REFUSED by the kernel journal (already_registered)");
    assert.ok(refusalSteps.some((b) => String(b.data?.error ?? "").includes(expectedKey)),
      "the refusal names the journal's OWN dispatchKey (journal-backed decision)");

    // Step 8: TOTAL EFFECT COUNT == 1 across BOTH instances + the journal
    // holds exactly ONE dispatch_intent and ZERO dispatch_settled.
    assert.equal(dispatches.n, 1, "step 8: the shared dispatch counter across BOTH instances is EXACTLY 1 (the replay never reached the transport)");
    const lines2 = journalLines(stateDir);
    const kinds2 = countByKind(lines2);
    assert.equal(kinds2.dispatch_intent, 1, "step 8: the journal still holds exactly ONE dispatch_intent");
    assert.equal(kinds2.dispatch_settled ?? 0, 0, "step 8: still ZERO dispatch_settled lines (the original settlement never happened)");
    assert.equal(kinds2.reconciled ?? 0, 1, "exactly ONE reconciled attest_effect line (the journal-derived decision)");
    assert.equal(kinds2.closed ?? 0, 1, "instance 2 closed the mission normally (the effect is resolved)");
    const reconciledLine = lines2.find((l) => l.kind === "reconciled");
    assert.equal((reconciledLine!.payload as any).action, "attest_effect", "the reconciled line is the attest_effect variant");
    assert.equal((reconciledLine!.payload as any).outcome, "applied", "the attest_effect outcome is applied");
    assert.equal((reconciledLine!.payload as any).operatorId, OPERATOR_ID, "the attestation carries the operator identity");
    assert.equal(kernel2.journal.state(MISSION_ID)!.status, "CLOSED", "the mission is CLOSED (terminal, resolved)");

    // The journal-backed evidence still reads applied/verified after the run
    // (mission-resolved; the inference ref is irrelevant to the match).
    const ev2 = seam2.effectEvidenceFor("oi-turn-9");
    assert.ok(ev2 !== undefined && ev2.state === "applied" && ev2.source === "verified",
      "the mission-resolved evidence resolver reads the journal attestation after the run");
  } finally {
    try { kernel1?.close(); } catch { /* already closed */ }
    try { kernel2?.close(); } catch { /* best effort */ }
    try { provider1?.close(); } catch { /* best effort */ }
    try { provider2?.close(); } catch { /* best effort */ }
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(dataDir1, { recursive: true, force: true });
    rmSync(dataDir2, { recursive: true, force: true });
  }
});
