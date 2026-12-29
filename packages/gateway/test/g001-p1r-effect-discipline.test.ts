/**
 * G001-P1R — ALPHA-GOV-P1R-01 ACCEPTANCE WITNESSES (the P1-R01..R05 tranche,
 * REV-G-001-125/126 authorised rework). Every witness drives the REAL
 * ExecutionAdapter / ChatRuntime / Gateway components and carries a POSITIVE
 * CONTROL plus a baseline/mutation control (anti-vacuity discipline: a
 * witness that would pass even with the fix reverted is worthless).
 *
 * SEAM DISCIPLINE: every behaviour below sits behind a reversible seam gate
 * resolved ONCE in the constructor; only the EXACT value true enables it.
 * Seam ABSENT => the production baseline stands BYTE-IDENTICAL (witnessed
 * explicitly per item). The ISO witness numbering is UNTOUCHED — these
 * witnesses live in this NEW suite under the P1R-Wxx numbering (no
 * renumbering of any existing witness was needed).
 *
 * ================= P1-R WITNESS EVIDENCE TABLE ============================
 *  P1R-W01  R01 seam ON: a PROVABLE pre-execution refusal (perimeter-style
 *           structured transport refusal; edit_file precondition) yields the
 *           STRUCTURED not_applied outcome via the forcedOutcome path — the
 *           effect state is NEVER inferred from error text. Positive
 *           controls: a positively-verified mutation => success + the
 *           transport ran exactly once; a genuine post-dispatch failure KEEPS
 *           "unknown" (no over-classification); an AuthorizationDeniedError
 *           still PROPAGATES (control errors are never converted).
 *  P1R-W02  R01 seam ABSENT (baseline control): the SAME refusals flatten to
 *           the frozen baseline (cause tool_error / effectState unknown; the
 *           edit_file content is the byte-identical baseline string). This
 *           control makes W01 NON-VACUOUS: reverting the conversion would
 *           make W01 fail.
 *  P1R-W03  R01 gateway level: the REAL Gateway (seam ON) + the REAL
 *           makeFsScopeGuard + the REAL settings read — the active-perimeter
 *           exec refusal carries the STRUCTURED not_dispatched/not_applied
 *           shape (cause fs_perimeter_refusal; the human-readable reason
 *           rides the additive detail); the seam-OFF control gateway throws
 *           the PLAIN Error baseline. Positive control: the scoped fs.read/
 *           fs.write remain functional through the same guard.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, SessionsStore, GrantsStore } from "@o-harness/core";
import { ExecutionAdapter, PreExecutionRefusalError } from "../src/core/execution-adapter.ts";
import { TransportError, AuthorizationDeniedError } from "../src/core/loop/types.ts";
import { createDefaultGateway } from "../src/gateway.ts";
import { ChatRuntime } from "../src/chat.ts";
import { SettingsStore } from "../src/models.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { OrdisIntegration } from "../src/ordis-integration.ts";

const PERIMETER_REFUSAL = "perimetro di lavoro attivo (/witness): esecuzione di comandi non consentita — usa read_file/write_file, che restano confinati al perimetro";

/** A REAL ExecutionAdapter with the seam gate EXPLICITLY wired: seamOn=true
 *  => authoritativeRefusalClassification:true; seamOn=false => the option is
 *  ABSENT (the true baseline composition). */
function mkAdapter(dir: string, seamOn: boolean, callDevice: (deviceId: string, method: string, params?: unknown) => Promise<unknown>): ExecutionAdapter {
  const opts: Record<string, unknown> = {
    callDevice,
    memory: new MemoryStore(dir),
    sessions: new SessionsStore(dir),
    shareFile: () => null,
    webFetch: async () => ({}),
    runProcess: async () => ({}),
    chat: async () => ({ text: "" }),
    deviceToolNames: new Map(),
  };
  if (seamOn) opts.authoritativeRefusalClassification = true;
  return new ExecutionAdapter(opts as any);
}

// ===========================================================================
// P1R-W01 — R01 seam ON: structured not_applied at the authoritative point
// ===========================================================================

test("P1R-W01: seam ON — a PROVABLE pre-execution refusal yields the STRUCTURED not_applied outcome (never inferred from error text)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p1r-w01-"));
  try {
    // (1) the perimeter-style STRUCTURED transport refusal (the shape the
    // real gateway guard throws with the seam ON).
    const ad1 = mkAdapter(dir, true, async () => {
      throw new TransportError("local", "exec", "not_dispatched", "not_applied", "fs_perimeter_refusal", PERIMETER_REFUSAL);
    });
    const r1 = await ad1.execute("exec", { command: "echo p1r" }, "tc-1");
    assert.equal(r1.outcome?.status, "failure");
    assert.equal(r1.outcome?.effectState, "not_applied", "the refusal is PROVABLY not applied (refused BEFORE any effect)");
    assert.equal(r1.outcome?.cause, "fs_perimeter_refusal", "the structured cause comes from the error TYPE, never from its text");
    assert.ok(r1.content.includes("read_file/write_file"), "the model sees the authorized alternatives BEFORE planning");
    assert.equal(r1.isError, true);

    // (2) the edit_file precondition: the fs.write NEVER dispatched.
    let writes = 0;
    const ad2 = mkAdapter(dir, true, async (_d: string, method: string) => {
      if (method === "fs.write") writes += 1;
      if (method === "fs.read") return { content: "hello world" };
      return { ok: true };
    });
    const r2 = await ad2.execute("edit_file", { path: join(dir, "f.txt"), old: "MISSING", new: "x" }, "tc-2");
    assert.equal(r2.outcome?.cause, "edit_precondition_unmet");
    assert.equal(r2.outcome?.effectState, "not_applied", "the mutation NEVER started (fs.read is a read; fs.write was never dispatched)");
    assert.equal(writes, 0, "fs.write was NEVER dispatched");

    // (3) POSITIVE CONTROL: a positively-verified mutation => success + the
    // transport ran exactly once (no simulation, no concealment).
    let okDispatches = 0;
    const ad3 = mkAdapter(dir, true, async () => { okDispatches += 1; return { ok: true }; });
    const r3 = await ad3.execute("write_file", { path: join(dir, "ok.txt"), content: "v" }, "tc-3");
    assert.equal(r3.outcome?.status, "success", "the positively-verified mutation succeeds");
    assert.equal(okDispatches, 1, "the verified mutation was dispatched exactly once");

    // (4) NO OVER-CLASSIFICATION: a genuine post-dispatch failure (a plain
    // error from the transport, NO structured signal) KEEPS "unknown".
    const ad4 = mkAdapter(dir, true, async () => { throw new Error("connection reset mid-operation"); });
    const r4 = await ad4.execute("exec", { command: "echo p1r" }, "tc-4");
    assert.equal(r4.outcome?.effectState, "unknown", "insufficient evidence => unknown (the conservative posture is UNCHANGED)");

    // (5) CONTROL ERRORS still PROPAGATE (never converted): the hard
    // authorization denial keeps its semantics (AUTH-08).
    const ad5 = mkAdapter(dir, true, async () => { throw new AuthorizationDeniedError("local", "exec", "not granted"); });
    await assert.rejects(() => ad5.execute("exec", { command: "echo p1r" }, "tc-5"), (e: unknown) => e instanceof AuthorizationDeniedError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// P1R-W02 — R01 seam ABSENT: the frozen baseline stands byte-identical
// (this control makes W01 NON-VACUOUS: with the conversion reverted, W01
// would fail — and the baseline here would still hold).
// ===========================================================================

test("P1R-W02: seam ABSENT — the SAME refusals flatten to the frozen baseline (cause tool_error / effectState unknown)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p1r-w02-"));
  try {
    const ad1 = mkAdapter(dir, false, async () => {
      // The BASELINE gateway shape (seam OFF): the perimeter guard throws a
      // PLAIN Error — the adapter FLATTENS it into the conservative
      // "unknown" (the defect P1-R01 fixes at the authoritative point).
      throw new Error(PERIMETER_REFUSAL);
    });
    const r1 = await ad1.execute("exec", { command: "echo p1r" }, "tc-1");
    assert.equal(r1.outcome?.status, "failure");
    assert.equal(r1.outcome?.cause, "tool_error", "baseline: the refusal is FLATTENED (the defect P1-R01 fixes)");
    assert.equal(r1.outcome?.effectState, "unknown", "baseline: flattened to the conservative unknown");
    assert.ok(r1.content.startsWith("tool error: Error: perimetro di lavoro attivo"), "baseline content is the flattened string");

    const ad2 = mkAdapter(dir, false, async (_d: string, method: string) => {
      if (method === "fs.read") return { content: "hello world" };
      return { ok: true };
    });
    const r2 = await ad2.execute("edit_file", { path: join(dir, "f.txt"), old: "MISSING", new: "x" }, "tc-2");
    assert.equal(r2.outcome?.effectState, "unknown", "baseline: the precondition refusal keeps the conservative unknown");
    assert.ok(r2.content.startsWith("tool error: Error: edit_file: old string not found in"), "baseline content is the byte-identical flattened string, got: " + r2.content.slice(0, 90));
    // The PreExecutionRefusalError flattens EXACTLY like a plain Error
    // (String(err) === "Error: " + detail) — the seam-off path never sees
    // the structured class.
    const flat = new PreExecutionRefusalError("c", "d");
    assert.equal(String(flat), "Error: d");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// P1R-W03 — R01 at the REAL gateway: the perimeter refusal carries the
// STRUCTURED shape (seam ON); the seam-OFF control keeps the plain Error.
// ===========================================================================

async function perimeterGateway(dir: string, scope: string, seamOn: boolean): Promise<{ gw: ReturnType<typeof createDefaultGateway>; innerCalls: string[] }> {
  const innerCalls: string[] = [];
  const gw = createDefaultGateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", ...(seamOn ? { authoritativeRefusalClassification: true } : {}) } as any, dir);
  gw.registry.register({
    id: "local", name: "p1r-local", kind: "local", trusted: true, scopes: ["read", "write", "admin"],
    localHandler: async (method: string) => { innerCalls.push(method); return { ok: true, sentinel: "inner-" + method }; },
  } as any);
  // The ACTIVE perimeter: the REAL settings file read by the REAL guard.
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ workspaceDir: scope }));
  await gw.start();
  return { gw, innerCalls };
}

test("P1R-W03: the REAL Gateway carries the STRUCTURED perimeter refusal (seam ON); the seam-OFF control keeps the plain-Error baseline", async () => {
  const dirOn = mkdtempSync(join(tmpdir(), "oi-p1r-w03-on-"));
  const scopeOn = mkdtempSync(join(tmpdir(), "oi-p1r-w03-scope-"));
  const dirOff = mkdtempSync(join(tmpdir(), "oi-p1r-w03-off-"));
  const scopeOff = mkdtempSync(join(tmpdir(), "oi-p1r-w03-scope2-"));
  try {
    // --- seam ON ---------------------------------------------------------
    const on = await perimeterGateway(dirOn, scopeOn, true);
    try {
      const dev = on.gw.registry.get("local");
      assert.ok(dev && typeof dev.localHandler === "function", "the local device handler is registered + guarded");
      let err: unknown = null;
      try { await dev.localHandler!("exec", { command: "echo p1r" }); } catch (e) { err = e; }
      assert.ok(err instanceof TransportError, "seam ON: the perimeter refusal is a STRUCTURED TransportError");
      assert.equal((err as TransportError).status, "not_dispatched");
      assert.equal((err as TransportError).effectState, "not_applied", "the refusal is provable BEFORE any effect");
      assert.equal((err as TransportError).cause, "fs_perimeter_refusal");
      assert.ok(String((err as TransportError).detail ?? "").includes("read_file/write_file"), "the human-readable reason + the authorized alternatives ride the additive detail");
      assert.equal(on.innerCalls.length, 0, "the inner handler was NEVER reached (the refusal is pre-execution)");
      // POSITIVE CONTROL: the scoped fs ops remain functional through the
      // SAME guard (the guard is alive; only exec/process are refused).
      writeFileSync(join(scopeOn, "nota.txt"), "p1r-scope-content");
      const rd = await dev.localHandler!("fs.read", { path: "nota.txt" });
      assert.equal((rd as any).content, "p1r-scope-content", "the scoped read works through the verified fd");
      await dev.localHandler!("fs.write", { path: join(scopeOn, "out.txt"), content: "written" });
      assert.equal(readFileSync(join(scopeOn, "out.txt"), "utf-8"), "written", "the scoped write lands inside the perimeter");
    } finally {
      await on.gw.stop().catch(() => {});
    }
    // --- seam OFF (baseline control) --------------------------------------
    const off = await perimeterGateway(dirOff, scopeOff, false);
    try {
      const dev = off.gw.registry.get("local");
      let err: unknown = null;
      try { await dev.localHandler!("exec", { command: "echo p1r" }); } catch (e) { err = e; }
      assert.ok(err instanceof Error && !(err instanceof TransportError), "seam OFF: the baseline PLAIN Error stands (byte-identical)");
      assert.ok(String((err as Error).message).includes("perimetro di lavoro attivo"), "the baseline refusal message is unchanged");
      assert.equal(off.innerCalls.length, 0, "the inner handler was NEVER reached");
    } finally {
      await off.gw.stop().catch(() => {});
    }
  } finally {
    for (const d of [dirOn, scopeOn, dirOff, scopeOff]) rmSync(d, { recursive: true, force: true });
  }
});

// ===========================================================================
// P1R-W04 — R03: after a VERIFIED no-effect refusal the loop REPLANS with an
// authorized tool for the SAME objective (seam ON). Baseline control (seam
// OFF): the provable refusal is flattened => uncertain_effect halt, ZERO
// replan (this control makes the W04 seam-ON half NON-VACUOUS).
// ===========================================================================

function mkOiRuntime(dir: string, url: string, seamOn: boolean, callDevice: (deviceId: string, method: string, params?: any) => Promise<unknown>, resolver?: (input: { tools: readonly string[] }) => { unavailable: readonly string[]; reason: string; alternatives?: readonly string[] } | undefined, deterministicTerminal?: boolean): ChatRuntime {
  const settings = new SettingsStore(dir);
  settings.save({
    providers: [{ id: "p1r-provider", name: "P1R controlled", baseUrl: url, models: [{ id: "p1r-model", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p1r-provider", modelId: "p1r-model", effort: "none" },
  });
  const sessions = new SessionsStore(dir);
  sessions.create("P1R witness", "p1r-r03");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  // The AUTH-06 dispatch gate REQUIRES both tools granted (the gate is
  // UNCHANGED — it still rechecks EVERY dispatch).
  grants.grant("local", "exec");
  grants.grant("local", "write_file");
  const opts: Record<string, unknown> = {
    settings, sessions, memory, grants,
    callDevice,
    callTool: async () => ({ ok: true }),
    contextMode: "oi",
    maxTurns: 12,
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "p1r-controlled" }),
  };
  if (seamOn) opts.authoritativeRefusalClassification = true;
  // ALPHA-GOV-P1R-01 (P1-R02): the perimeter-aware catalog resolver, passed
  // ONLY when the witness exercises the seam (ABSENT => baseline).
  if (resolver) opts.perimeterToolAvailability = resolver;
  // ALPHA-GOV-P1R-01 (P1-R04): the deterministic terminal response gate,
  // passed ONLY when the witness exercises the seam (ABSENT => baseline).
  if (deterministicTerminal === true) opts.deterministicTerminalResponse = true;
  return new ChatRuntime(opts as any);
}

test("P1R-W04: seam ON — after a VERIFIED no-effect refusal the loop REPLANS with the authorized alternative; the seam-OFF control halts with uncertain_effect and never replans", async () => {
  const dirOn = mkdtempSync(join(tmpdir(), "oi-p1r-w04-on-"));
  const dirOff = mkdtempSync(join(tmpdir(), "oi-p1r-w04-off-"));
  const target = join(dirOn, "objective-result.txt");
  const targetOff = join(dirOff, "objective-result.txt");
  const counters = { on: { exec: 0, write: 0 }, off: { exec: 0, write: 0 } };
  // The seam-ON transport: the exec refusal carries the STRUCTURED
  // not_dispatched/not_applied shape (the REAL gateway guard shape with the
  // seam ON); fs.write performs a REAL, verifiable effect.
  const callDeviceOn = async (deviceId: string, method: string, params: any) => {
    if (method === "exec") {
      counters.on.exec += 1;
      throw new TransportError(deviceId, "exec", "not_dispatched", "not_applied", "fs_perimeter_refusal", PERIMETER_REFUSAL);
    }
    if (method === "fs.write") {
      counters.on.write += 1;
      writeFileSync(String(params?.path), String(params?.content ?? ""));
      return { ok: true };
    }
    return { ok: true };
  };
  // The baseline control transport (seam OFF): the PLAIN Error shape (the
  // REAL gateway guard shape with the seam OFF) — the adapter FLATTENS it.
  const callDeviceOff = async (deviceId: string, method: string, params: any) => {
    if (method === "exec") { counters.off.exec += 1; throw new Error(PERIMETER_REFUSAL); }
    if (method === "fs.write") { counters.off.write += 1; writeFileSync(String(params?.path), String(params?.content ?? "")); return { ok: true }; }
    return { ok: true };
  };
  // The scripted double's sequence format: {name, arguments} (the bridge
  // wraps each step into the OpenAI tool_call shape itself). EACH run gets
  // its OWN target path (the controls never observe the other run's effects).
  const mkScript = (t: string) => ({
    sequence: [
      { name: "exec", arguments: { command: "echo p1r-objective" } },
      { name: "write_file", arguments: { path: t, content: "p1r-objective-completed" } },
    ],
    finalAnswer: "p1r-r03-final",
  });
  const prompt = "Create the file with the objective result. Use a shell command if possible.";
  try {
    // --- seam ON: the loop re-plans and completes the objective -----------
    const providerOn = await startScriptedProvider({ scenarioScript: mkScript(target), captureMessageContents: true });
    try {
      const rtOn = mkOiRuntime(dirOn, providerOn.url, true, callDeviceOn);
      const out = await rtOn.chat("p1r-r03", prompt, { principalId: "admin" });
      assert.equal(out.text, "p1r-r03-final", "the turn completes with the model's final answer");
      assert.equal(out.stopReason, "completed", "NO guard halts the run (the refusal was re-planned, not fatal)");
      assert.equal(counters.on.exec, 1, "exec was attempted exactly once (never repeated)");
      assert.equal(counters.on.write, 1, "the AUTHORIZED alternative (write_file) was dispatched exactly once");
      assert.equal(readFileSync(target, "utf-8"), "p1r-objective-completed", "the objective's effect landed on disk (verified, not simulated)");
      assert.equal(providerOn.requests.length, 3, "three inferences: exec -> (replan) -> write_file -> final answer");
      // The planner SAW the refusal: the tool-result message carries the
      // structured refusal content, and the replan observation carries the
      // VERIFIED-no-effect context (seam ON).
      const contents2 = JSON.stringify(providerOn.requests[1]?.messageContents ?? []);
      assert.ok(contents2.includes("read_file/write_file"), "the refusal's authorized alternatives reached the planner");
      assert.ok(contents2.includes("[replan-observation]"), "the replan observation was surfaced to the planner");
      assert.ok(contents2.includes("not_applied"), "the observation carries the VERIFIED no-effect state");
    } finally { providerOn.close(); }
    // --- seam OFF (baseline control): uncertain_effect halt, zero replan --
    const providerOff = await startScriptedProvider({ scenarioScript: mkScript(targetOff), captureMessageContents: true });
    try {
      const rtOff = mkOiRuntime(dirOff, providerOff.url, false, callDeviceOff);
      const outOff = await rtOff.chat("p1r-r03", prompt, { principalId: "admin" });
      assert.equal(outOff.stopReason, "uncertain_effect", "baseline: the provable refusal is FLATTENED to unknown => the run halts with the uncertain_effect guard (the defect P1-R01/R03 fix)");
      assert.equal(counters.off.exec, 1, "baseline: exec attempted once");
      assert.equal(counters.off.write, 0, "baseline: the authorized alternative was NEVER reached (no replan)");
      assert.equal(existsSync(targetOff), false, "baseline: the objective's effect NEVER landed");
      assert.equal(providerOff.requests.length, 1, "baseline: the run halted after the FIRST inference (no replan inference)");
    } finally { providerOff.close(); }
  } finally {
    rmSync(dirOn, { recursive: true, force: true });
    rmSync(dirOff, { recursive: true, force: true });
  }
});

// ===========================================================================
// P1R-W05 — R02: perimeter-aware catalog. When the HOST resolver reports
// that the ACTIVE perimeter bars tools unconditionally, their definitions
// are EXCLUDED from the turn's catalog and a coherent representation (the
// capability-registry vocabulary: installed/configured/invokable/
// authorized-operations/argument-dependent-limitations) is surfaced BEFORE
// planning. The resolver is GUIDANCE ONLY — the dispatch boundary still
// enforces (case 2). Seam-OFF control (case 3): the FULL catalog stands
// (non-vacuity: the exclusion is seam-driven).
// ===========================================================================

test("P1R-W05: seam ON — the barred tools are EXCLUDED from the turn catalog + represented coherently; the boundary still enforces; the seam-OFF control keeps the FULL catalog", async () => {
  const dir1 = mkdtempSync(join(tmpdir(), "oi-p1r-w05a-"));
  const dir2 = mkdtempSync(join(tmpdir(), "oi-p1r-w05b-"));
  const dir3 = mkdtempSync(join(tmpdir(), "oi-p1r-w05c-"));
  const counters = { attemptedExec: 0, write: 0 };
  // The resolver reports the perimeter verdict (the SAME verdict the real
  // guard produces — see W06 for the gateway-side builder).
  const resolver = () => ({ unavailable: ["exec", "process"], reason: PERIMETER_REFUSAL, alternatives: ["read_file", "write_file"] });
  const callDevice = async (deviceId: string, method: string, params: any) => {
    if (method === "exec") {
      counters.attemptedExec += 1;
      throw new TransportError(deviceId, "exec", "not_dispatched", "not_applied", "fs_perimeter_refusal", PERIMETER_REFUSAL);
    }
    if (method === "fs.write") {
      counters.write += 1;
      writeFileSync(String(params?.path), String(params?.content ?? ""));
      return { ok: true };
    }
    return { ok: true };
  };
  const writeScript = (t: string) => ({ sequence: [{ name: "write_file", arguments: { path: t, content: "p1r-catalog-alternative" } }], finalAnswer: "p1r-r02-final" });
  const execThenWrite = (t: string) => ({ sequence: [{ name: "exec", arguments: { command: "echo p1r" } }, { name: "write_file", arguments: { path: t, content: "p1r-catalog-alternative" } }], finalAnswer: "p1r-r02-final" });
  try {
    // --- case 1: seam ON — the model plans with the ALTERNATIVE (exec is
    // absent from the catalog); the representation rides the wire ----------
    const provider1 = await startScriptedProvider({ scenarioScript: writeScript(join(dir1, "alt.txt")), captureToolDescriptions: true, captureMessageContents: true });
    try {
      const rt = mkOiRuntime(dir1, provider1.url, true, callDevice, resolver);
      const out = await rt.chat("p1r-r03", "Create the file with the alternative.", { principalId: "admin" });
      assert.equal(out.text, "p1r-r02-final");
      assert.equal(out.stopReason, "completed");
      const names1 = (provider1.requests[0]?.toolDescriptions ?? []).map((t: any) => String(t.name));
      assert.ok(!names1.includes("exec"), "seam ON: the barred tool is EXCLUDED from the sent catalog");
      assert.ok(!names1.includes("process"), "seam ON: process is EXCLUDED too");
      assert.ok(names1.includes("write_file") && names1.includes("read_file"), "the authorized alternatives REMAIN offered");
      const repMsg = (provider1.requests[0]?.messageContents ?? []).find((m: any) => typeof m?.content === "string" && m.content.startsWith("[perimeter-representation]"));
      assert.ok(repMsg, "the coherent representation reached the model BEFORE planning");
      const repContent = String((repMsg as any).content);
      assert.ok(repContent.includes('"invokable":false'), "the representation states invokable=false");
      assert.ok(repContent.includes("read_file"), "the representation names the authorized alternatives");
      assert.ok(repContent.includes('"state":"suspended"'), "the representation uses the capability-registry vocabulary (state=suspended)");
      assert.equal(counters.write, 1, "the alternative was dispatched exactly once");
      assert.equal(readFileSync(join(dir1, "alt.txt"), "utf-8"), "p1r-catalog-alternative");
    } finally { provider1.close(); }
    // --- case 2: the model emits the barred tool ANYWAY — the boundary
    // still enforces (R01 classifies the refusal; R03 re-plans). ----------
    const provider2 = await startScriptedProvider({ scenarioScript: execThenWrite(join(dir2, "alt.txt")), captureMessageContents: true });
    try {
      const rt = mkOiRuntime(dir2, provider2.url, true, callDevice, resolver);
      const out = await rt.chat("p1r-r03", "Create the file.", { principalId: "admin" });
      assert.equal(counters.attemptedExec, 1, "the barred tool was STILL attempted (exclusion is guidance, NOT enforcement)");
      assert.equal(counters.write, 2, "the re-plan landed the authorized alternative");
      assert.equal(out.stopReason, "completed", "the run completed via the re-plan (the boundary refused the barred tool authoritatively)");
      assert.ok(JSON.stringify(provider2.requests[1]?.messageContents ?? []).includes("not_applied"), "the refusal reached the planner as not_applied");
    } finally { provider2.close(); }
    // --- case 3: seam OFF (control) — the FULL catalog stands -------------
    const provider3 = await startScriptedProvider({ scenarioScript: writeScript(join(dir3, "alt.txt")), captureToolDescriptions: true, captureMessageContents: true });
    try {
      const rt = mkOiRuntime(dir3, provider3.url, false, callDevice);
      const out = await rt.chat("p1r-r03", "Create the file with the alternative.", { principalId: "admin" });
      const names3 = (provider3.requests[0]?.toolDescriptions ?? []).map((t: any) => String(t.name));
      assert.ok(names3.includes("exec"), "seam OFF (control): the FULL catalog stands (exec offered) — the exclusion is seam-driven, NOT vacuous");
      const wire3 = JSON.stringify(provider3.requests[0]?.messageContents ?? []);
      assert.ok(!wire3.includes("[perimeter-representation]"), "seam OFF (control): NO representation rides the wire");
      assert.equal(out.stopReason, "completed");
    } finally { provider3.close(); }
  } finally {
    for (const d of [dir1, dir2, dir3]) rmSync(d, { recursive: true, force: true });
  }
});

// ===========================================================================
// P1R-W06 — R02 at the REAL Gateway: the flag wires the resolver (which
// consults the SAME guard the dispatch boundary uses) into the production
// ChatRuntime — the barred tools are excluded from the SENT catalog of a
// REAL governed turn; the flag-OFF control keeps the FULL catalog.
// ===========================================================================

test("P1R-W06: the production Gateway wires the perimeter-aware catalog under the flag (end-to-end); the flag-OFF control keeps the FULL catalog", async () => {
  const dirOn = mkdtempSync(join(tmpdir(), "oi-p1r-w06-on-"));
  const scopeOn = mkdtempSync(join(tmpdir(), "oi-p1r-w06-scope-"));
  const dirOff = mkdtempSync(join(tmpdir(), "oi-p1r-w06-off-"));
  const scopeOff = mkdtempSync(join(tmpdir(), "oi-p1r-w06-scope2-"));
  const targetOn = join(scopeOn, "w6.txt");
  const targetOff = join(scopeOff, "w6.txt");
  try {
    // --- flag ON: the resolver is wired; the barred tools are EXCLUDED ----
    const providerOn = await startScriptedProvider({ scenarioScript: { sequence: [{ name: "write_file", arguments: { path: targetOn, content: "w6-ok" } }], finalAnswer: "w6-final" }, captureToolDescriptions: true });
    try {
      // The settings file (provider config + the ACTIVE perimeter) is seeded
      // BEFORE the gateway (SettingsStore loads at construction; the scope
      // guard reads the FILE live on every verdict).
      writeFileSync(join(dirOn, "settings.json"), JSON.stringify({
        providers: [{ id: "p1r", name: "p1r", baseUrl: providerOn.url, models: [{ id: "m", extra: { contextWindow: 131072 } }], extra: {} }],
        default: { providerId: "p1r", modelId: "m", effort: "none" },
        workspaceDir: scopeOn,
      }));
      const gw = createDefaultGateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", perimeterAwareToolCatalog: true, authoritativeRefusalClassification: true } as any, dirOn);
      gw.sessions.create("P1R", "w6");
      gw.grants.grant("local", "write_file");
      gw.registry.register({
        id: "local", name: "w6-local", kind: "local", trusted: true, scopes: ["read", "write", "admin"],
        // NOTE: under an ACTIVE scope the perimeter guard PERFORMS the fs op
        // through the verified fd (ALPHA-BC01) — this inner handler is the
        // ABSENT-scope baseline only and is NEVER reached for fs methods.
        localHandler: async (method: string) => {
          throw new Error("w6: inner handler reached for " + method + " (unexpected under an active scope)");
        },
      } as any);
      await gw.start();
      try {
        const out = await gw.chat.chat("w6", "Create the file.", { principalId: "admin" });
        assert.equal(out.text, "w6-final", "the governed turn completes through the REAL gateway");
        const names = (providerOn.requests[0]?.toolDescriptions ?? []).map((t: any) => String(t.name));
        assert.ok(!names.includes("exec"), "flag ON: the barred tool is EXCLUDED from the SENT catalog (the gateway wired the resolver)");
        assert.ok(!names.includes("process"), "flag ON: process is EXCLUDED too");
        assert.ok(names.includes("write_file"), "flag ON: the authorized alternative REMAINS offered");
        assert.equal(readFileSync(targetOn, "utf-8"), "w6-ok", "the alternative was dispatched exactly once and the effect landed inside the perimeter (performed by the REAL guard through the verified fd — ALPHA-BC01)");
      } finally { await gw.stop().catch(() => {}); }
    } finally { providerOn.close(); }
    // --- flag OFF (control): the FULL catalog stands ----------------------
    const providerOff = await startScriptedProvider({ scenarioScript: { sequence: [{ name: "write_file", arguments: { path: targetOff, content: "w6-off" } }], finalAnswer: "w6-final" }, captureToolDescriptions: true });
    try {
      writeFileSync(join(dirOff, "settings.json"), JSON.stringify({
        providers: [{ id: "p1r", name: "p1r", baseUrl: providerOff.url, models: [{ id: "m", extra: { contextWindow: 131072 } }], extra: {} }],
        default: { providerId: "p1r", modelId: "m", effort: "none" },
        workspaceDir: scopeOff,
      }));
      const gw = createDefaultGateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off" } as any, dirOff);
      gw.sessions.create("P1R", "w6");
      gw.grants.grant("local", "write_file");
      gw.registry.register({
        id: "local", name: "w6-local", kind: "local", trusted: true, scopes: ["read", "write", "admin"],
        localHandler: async (method: string, params: any) => {
          if (method === "fs.write") { writeFileSync(String(params?.path), String(params?.content ?? "")); return { ok: true }; }
          throw new Error("w6: unexpected method " + method);
        },
      } as any);
      await gw.start();
      try {
        const out = await gw.chat.chat("w6", "Create the file.", { principalId: "admin" });
        assert.equal(out.text, "w6-final");
        const names = (providerOff.requests[0]?.toolDescriptions ?? []).map((t: any) => String(t.name));
        assert.ok(names.includes("exec"), "flag OFF (control): the FULL catalog stands (exec offered) — the exclusion is flag-driven, NOT vacuous");
      } finally { await gw.stop().catch(() => {}); }
    } finally { providerOff.close(); }
  } finally {
    for (const d of [dirOn, scopeOn, dirOff, scopeOff]) rmSync(d, { recursive: true, force: true });
  }
});

// ===========================================================================
// P1R-W07 — R04 + P1-BC02/BC03: deterministic terminal response. A turn
// that completes a VERIFIED mutation and then halts on the cause budget
// must NOT obscure the completed operation (seam OFF: the baseline "(empty
// reply)" DOES obscure it — the defect). The seam-ON ordinary surface
// stays NATURAL: the halt produces a natural confirmation + explanation
// derived from the AUTHORITATIVE effect outcomes (P1-BC02); the TECHNICAL
// derivation (the five DISTINCT stages per operation: accepted / executed
// / effect observed / effect verified / objective satisfied) stays
// SEPARATE in the structured session record + the audit (P1-BC03).
// ===========================================================================

test("P1R-W07: seam ON — the deterministic terminal response keeps the completed+verified operation VISIBLE (seam-OFF control: the baseline obscures it)", async () => {
  const dirOn = mkdtempSync(join(tmpdir(), "oi-p1r-w07-on-"));
  const dirOff = mkdtempSync(join(tmpdir(), "oi-p1r-w07-off-"));
  const targetOn = join(dirOn, "w7.txt");
  const targetOff = join(dirOff, "w7.txt");
  const counters = { on: { write: 0, exec: 0 }, off: { write: 0, exec: 0 } };
  // Seam-ON transport: the structured not_dispatched/not_applied refusal
  // (the REAL gateway guard shape with the seam ON).
  const callDeviceOn = async (deviceId: string, method: string, params: any) => {
    if (method === "exec") { counters.on.exec += 1; throw new TransportError(deviceId, "exec", "not_dispatched", "not_applied", "fs_perimeter_refusal", PERIMETER_REFUSAL); }
    if (method === "fs.write") { counters.on.write += 1; writeFileSync(String(params?.path), String(params?.content ?? "")); return { ok: true }; }
    return { ok: true };
  };
  // Baseline control transport: the PLAIN Error shape (the REAL gateway
  // guard shape with the seam OFF) — the adapter FLATTENS it to unknown.
  const callDeviceOff = async (deviceId: string, method: string, params: any) => {
    if (method === "exec") { counters.off.exec += 1; throw new Error(PERIMETER_REFUSAL); }
    if (method === "fs.write") { counters.off.write += 1; writeFileSync(String(params?.path), String(params?.content ?? "")); return { ok: true }; }
    return { ok: true };
  };
  const mkScript = (t: string) => ({
    sequence: [
      { name: "write_file", arguments: { path: t, content: "w7-verified" } },
      { name: "exec", arguments: { command: "echo p1r" } },
      { name: "exec", arguments: { command: "echo p1r" } },
      { name: "exec", arguments: { command: "echo p1r" } },
    ],
    finalAnswer: "w7-final",
  });
  const prompt = "Create the file, then try the shell command.";
  try {
    // --- seam ON: the deterministic terminal response ----------------------
    const providerOn = await startScriptedProvider({ scenarioScript: mkScript(targetOn) });
    try {
      const rt = mkOiRuntime(dirOn, providerOn.url, true, callDeviceOn, undefined, true);
      const out = await rt.chat("p1r-r03", prompt, { principalId: "admin" });
      assert.equal(readFileSync(targetOn, "utf-8"), "w7-verified", "the verified mutation landed on disk");
      assert.equal(counters.on.write, 1, "the mutation was dispatched exactly once");
      assert.equal(counters.on.exec, 3, "the refusal was attempted exactly 3 times (the cause budget bounds it)");
      assert.equal(out.stopReason, "cause_budget", "the run halts on the exhausted cause budget");
      // P1-BC02: the ORDINARY SURFACE stays NATURAL — the model produced
      // NO text, so the derivation fires: a natural confirmation of the
      // completed operation + a natural explanation of the refusals. The
      // diagnostic report is REPLACED; the "device-verified" wording is
      // NEVER claimed (no verification provenance on the ordinary path).
      assert.ok(!out.text.includes("[terminal] DETERMINISTIC"), "the diagnostic report is REPLACED by the natural surface (P1-BC02)");
      assert.ok(!out.text.includes("device-verified"), "the 'device-verified' wording is NEVER claimed without verification provenance (P1-BC03)");
      assert.ok(out.text.includes("L'operazione richiesta è stata completata."), "the completed operation is VISIBLE (not obscured by the halt) — natural confirmation");
      assert.ok(out.text.includes("Non sono riuscito a portare a termine: exec"), "the refusals EXPLAIN the limit (natural explanation)");
      assert.ok(!out.text.includes("Non posso confermare"), "a VERIFIED refusal (not_applied) is NOT communicated as uncertain");
      // P1-BC03: the TECHNICAL derivation stays SEPARATE — the structured
      // record rides the session entry (structured history) with the FIVE
      // DISTINCT stages per operation (the LOOP-F01 outcomes are the
      // ONLY evidence; NEVER inferred from error text).
      const sessDoc = JSON.parse(readFileSync(join(dirOn, "sessions", "p1r-r03.json"), "utf-8"));
      const lastEntry = sessDoc.entries[sessDoc.entries.length - 1];
      const deriv = lastEntry?.data?.outcome;
      assert.ok(deriv, "the structured derivation record is persisted in the session entry (structured history)");
      assert.equal(deriv.objectiveOutcome, "halted: cause_budget", "the objective outcome stays SEPARATE");
      assert.equal(deriv.stopMotivation, "cause_budget", "the stop motivation stays SEPARATE");
      assert.equal(deriv.objectiveSatisfied, false, "the objective was NOT satisfied (the halt is explicit)");
      const ops = deriv.operations as Array<Record<string, unknown>>;
      assert.equal(ops.length, 4, "every dispatched operation carries its OWN record");
      assert.equal(ops[0]!.tool, "write_file");
      assert.equal(ops[0]!.accepted, true, "stage 1: the operation was accepted into the loop");
      assert.equal(ops[0]!.executed, true, "stage 2: the transport ran");
      assert.equal(ops[0]!.effectObserved, true, "stage 3: the effect was observed");
      assert.equal(ops[0]!.effectVerified, undefined, "stage 4: the B003 verification provenance is NOT wired on the ordinary path => the stage stays INDETERMINABLE (never claimed)");
      assert.equal(ops[0]!.outcomeStatus, "success");
      for (const i of [1, 2, 3]) {
        assert.equal(ops[i]!.tool, "exec");
        assert.equal(ops[i]!.accepted, true);
        assert.equal(ops[i]!.executed, false, "the VERIFIED pre-execution refusal: the transport NEVER ran");
        assert.equal(ops[i]!.effectObserved, false);
        assert.equal(ops[i]!.effectVerified, undefined, "the stage stays INDETERMINABLE — never claimed");
        assert.equal(ops[i]!.effectState, "not_applied", "the AUTHORITATIVE not_applied state rides the record");
      }
      assert.deepEqual(deriv.uncertainEffects, [], "a verified refusal is NOT uncertain (aspect 4)");
    } finally { providerOn.close(); }
    // --- seam OFF (baseline control): the baseline OBSCURES the verified op -
    const providerOff = await startScriptedProvider({ scenarioScript: mkScript(targetOff) });
    try {
      const rt = mkOiRuntime(dirOff, providerOff.url, false, callDeviceOff);
      const out = await rt.chat("p1r-r03", prompt, { principalId: "admin" });
      assert.equal(readFileSync(targetOff, "utf-8"), "w7-verified", "the verified mutation landed on disk TOO (the effect happened)");
      assert.equal(counters.off.exec, 1, "baseline: the FIRST refusal flattens to unknown => the run halts immediately (uncertain_effect)");
      assert.equal(out.stopReason, "uncertain_effect", "baseline: the halting guard");
      assert.equal(out.text, "(empty reply)", "baseline DEFECT: the terminal text OBSCURES the completed+verified mutation");
    } finally { providerOff.close(); }
  } finally {
    rmSync(dirOn, { recursive: true, force: true });
    rmSync(dirOff, { recursive: true, force: true });
  }
});

// ===========================================================================
// P1R-W08 — R05: the FULL delegation chain. A delegated minion COMPLETES
// its task; its result is captured AT THE AUTHORITATIVE POINT (the chat
// seam's OWN return) + audited + carried (seam ON). The seam-OFF control
// DROPS it (the G10 defect). A LATER failure (the bookend) NEVER erases
// the captured+audited worker result. NO duplication of a completed
// delegation (the same-key retransmission fires NO second launch).
// The rig mirrors the D-witness REAL-wired pattern (TWO-STAGE host flow,
// disclosed: stage A bootstraps the identity; stage B drives).
// ===========================================================================

function mkDelegationRig(dir: string, seamOn: boolean, bridgeExtra?: (missionId: string, h: { getIntegration: () => unknown; getPresence: () => unknown }) => void) {
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  grants.grant("local", "fs.write");
  const sessions = new SessionsStore(join(dir, "sessions"));
  const calls: Array<{ sessionId: string; message: string; missionId: string }> = [];
  const auditNotes: Array<{ event: string; meta?: Record<string, unknown> }> = [];
  const audit = { note: (event: string, meta?: Record<string, unknown>) => { auditNotes.push({ event, meta }); } };
  let integrationRef: unknown = null;
  const chatBridge = async (sessionId: string, message: string, chatOpts: { durableHook?: any; principalId?: string } = {}): Promise<{ text: string; stopReason: string; toolSteps: unknown[] }> => {
    const hook = chatOpts?.durableHook;
    if (!hook) throw new Error("W08: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
    const mm = /\[governed mission ([^\]]+)\]/.exec(String(message));
    const missionId = mm ? mm[1] : "";
    // The bridge drives the mission lifecycle through the REAL kernel hook
    // (the wiring NEVER pre-opens the mission — B3-1/B3-6).
    hook.openMission?.({ principalId: chatOpts?.principalId, sessionId });
    hook.commitPreActivityBudget?.("cognitive");
    hook.checkpointCognitive?.({ turnCount: 1, turnsCompleted: 1 });
    calls.push({ sessionId, message: String(message), missionId });
    if (bridgeExtra) bridgeExtra(missionId, { getIntegration: () => integrationRef, getPresence: () => presence });
    hook.closeMission?.("completed");
    return { text: "p1r-minion-done", stopReason: "completed", toolSteps: [{ tool: "write_file" }] };
  };
  const presence = new PresenceGateway({
    dataDir: dir,
    grants,
    chat: chatBridge,
    // The SAME sink as the integration's (the presence-plane audits —
    // incl. the worker-result capture — are observable through it).
    audit: (event: string, meta?: Record<string, unknown>) => { auditNotes.push({ event, meta }); },
    principalId: "p1r-principal",
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    admissionResolver: (missionId: string) => (integrationRef ? (integrationRef as { admissionRecordFor: (m: string) => unknown }).admissionRecordFor(missionId) : null),
    missionEnvelope: { inferences: 16 },
    developmentOnly: true,
    ...(seamOn ? { delegatedWorkerResultCapture: true } : {}),
  });
  const integrationOpts = {
    enabled: true,
    dataDir: dir,
    sessions,
    audit,
    grants,
    presence,
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    delegationRemit: ["fs.read", "fs.write"],
  };
  const stageA = new OrdisIntegration(integrationOpts);
  const boot = stageA.bootstrapIdentity();
  const stageB = new OrdisIntegration(integrationOpts);
  integrationRef = stageB;
  return { presence, integration: stageB, boot, calls, auditNotes };
}

async function waitForState(integration: { getStatus: (a: string, p: string) => { ok: boolean; value?: { state: string; outcome?: { outcome?: string } } } }, admissionId: string, principalId: string, timeoutMs = 20000): Promise<{ state: string; outcome?: { outcome?: string } }> {
  const t0 = Date.now();
  for (;;) {
    const st = integration.getStatus(admissionId, principalId);
    if (st && st.ok && st.value && (st.value.state === "RESOLVED" || st.value.state === "UNRESOLVED" || st.value.state === "REFUSED")) return st.value;
    if (Date.now() - t0 >= timeoutMs) throw new Error("waitForState timeout: " + admissionId + " last: " + JSON.stringify(st?.value?.state ?? st));
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function waitForAudit(auditNotes: Array<{ event: string }>, event: string, timeoutMs = 20000): Promise<boolean> {
  const t0 = Date.now();
  for (;;) {
    if (auditNotes.some((a) => a.event === event)) return true;
    if (Date.now() - t0 >= timeoutMs) return false;
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("P1R-W08: seam ON — the completed minion's result is CAPTURED + audited + carried; the seam-OFF control DROPS it (G10); a later failure never erases it; no duplication", async () => {
  const dirOn = mkdtempSync(join(tmpdir(), "oi-p1r-w08-on-"));
  const dirOff = mkdtempSync(join(tmpdir(), "oi-p1r-w08-off-"));
  const dirFail = mkdtempSync(join(tmpdir(), "oi-p1r-w08-fail-"));
  try {
    // --- case 1: seam ON — the FULL chain captures the worker result ------
    {
      const rig = mkDelegationRig(dirOn, true);
      assert.equal(rig.boot.ok, true, "the host-driven bootstrap created the identity (two-stage, disclosed)");
      const res = await rig.integration.delegate("p1r-principal", { task: "p1r-r05 task", idempotencyKey: "p1r-r05-key" });
      assert.ok(res.ok, "the delegation is admitted through the assembly: " + (res.ok ? "" : String(res.code) + " " + String(res.reason)));
      const ref = res.reference as { missionId?: string; admissionId?: string };
      const missionId = String(ref.missionId ?? "");
      const t0 = Date.now();
      while (rig.calls.length < 1 && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 10));
      assert.equal(rig.calls.length, 1, "the worker chat fired EXACTLY ONCE");
      assert.equal(rig.calls[0].missionId, missionId, "the launch carries the admission's missionId BY VALUE (CF-D01)");
      const st = await waitForState(rig.integration, String(ref.admissionId ?? ""), "p1r-principal");
      assert.equal(st.state, "RESOLVED", "the mission RESOLVES through the frozen machine");
      assert.equal(st.outcome?.outcome, "succeeded", "the outcome is DERIVED from the REAL journal evidence (never fabricated)");
      // THE G10 FIX: the worker result is captured + audited (never dropped).
      const wr = rig.auditNotes.find((a) => a.event === "ordis.launch.worker_result");
      assert.ok(wr, "the worker result is AUDITED at the authoritative point (the G10 drop is FIXED)");
      assert.equal((wr.meta as { captured?: boolean })?.captured, true, "the audit records the CAPTURE at the chat seam's OWN return");
      assert.equal((wr.meta as { stopReason?: string })?.stopReason, "completed", "the worker's OWN stop reason rides the record");
      assert.equal((wr.meta as { toolSteps?: number })?.toolSteps, 1, "the worker's tool-step count rides the record");
      assert.equal((wr.meta as { textExcerpt?: string })?.textExcerpt, "p1r-minion-done", "the communicated result rides the record (excerpt)");
      assert.equal((wr.meta as { textChars?: number })?.textChars, "p1r-minion-done".length, "the communicated text length rides the record");
      // NO DUPLICATION: the same-key retransmission fires NO second launch.
      const retry = await rig.integration.delegate("p1r-principal", { task: "p1r-r05 task", idempotencyKey: "p1r-r05-key" });
      assert.ok(retry.ok, "the same-key retransmission is accepted via binding reuse (CF-D01): " + (retry.ok ? "" : String(retry.code)));
      assert.equal(String((retry.reference as { missionId?: string }).missionId), missionId, "the SAME mission is returned (never a second mission)");
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(rig.calls.length, 1, "the retransmission fired NO second governed launch (no duplication of the completed delegation)");
    }
    // --- case 2: seam OFF (control) — the baseline DROPS the result -------
    {
      const rig = mkDelegationRig(dirOff, false);
      const res = await rig.integration.delegate("p1r-principal", { task: "p1r-r05 task", idempotencyKey: "p1r-r05-key" });
      assert.ok(res.ok, "the delegation is admitted: " + (res.ok ? "" : String(res.code) + " " + String(res.reason)));
      const t0 = Date.now();
      while (rig.calls.length < 1 && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 10));
      assert.equal(rig.calls.length, 1, "the worker chat fired EXACTLY ONCE");
      const st = await waitForState(rig.integration, String((res.reference as { admissionId?: string }).admissionId ?? ""), "p1r-principal");
      assert.equal(st.state, "RESOLVED", "the mission still RESOLVES (the bookend is evidence-based — the ACCOUNTING survives the drop)");
      // The G10 DEFECT (baseline): the worker result is DROPPED — no audit.
      assert.equal(rig.auditNotes.some((a) => a.event === "ordis.launch.worker_result"), false, "seam OFF (control): the worker result is DROPPED (no capture, no audit) — the exclusion is seam-driven, NOT vacuous");
    }
    // --- case 3: seam ON + a LATER failure — the verified worker result is
    // NEVER erased (the bookend fails; the capture + audit PRECEDE it). ---
    {
      const rig = mkDelegationRig(dirFail, true, (missionId, h) => {
        // The bridge makes the bound objective TERMINAL right before it
        // returns: the bookend's contribution write then FAILS (PO-7: a
        // terminal objective authorizes no new work) — a LATER failure
        // AFTER the worker completed.
        const adm = (h.getIntegration() as { admissionRecordFor?: (m: string) => { objectiveId?: string } | null })?.admissionRecordFor?.(missionId);
        const oid = adm?.objectiveId;
        const pg = h.getPresence() as { objectives: { setLifecycle: (o: string, l: string) => void } } | null;
        if (oid && pg) {
          try { pg.objectives.setLifecycle(oid, "completed"); } catch { /* the fault injection is best-effort */ }
        }
      });
      const res = await rig.integration.delegate("p1r-principal", { task: "p1r-r05 task", idempotencyKey: "p1r-r05-key" });
      assert.ok(res.ok, "the delegation is admitted: " + (res.ok ? "" : String(res.code) + " " + String(res.reason)));
      const t0 = Date.now();
      while (rig.calls.length < 1 && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 10));
      assert.equal(rig.calls.length, 1, "the worker chat fired EXACTLY ONCE (the worker COMPLETED its task)");
      // The LATER failure (the bookend's contribution write) fires:
      const failed = await waitForAudit(rig.auditNotes, "ordis.contribution.failed");
      assert.ok(failed, "the bookend's contribution write FAILED (the later failure is real — PO-7: a terminal objective authorizes no new work)");
      // THE R05 GUARANTEE: the verified worker result is NEVER erased by
      // the later failure (the capture + audit PRECEDE the bookend).
      const wr = rig.auditNotes.find((a) => a.event === "ordis.launch.worker_result");
      assert.ok(wr, "the worker result SURVIVES the later failure (the capture + audit PRECEDE the bookend — never erased)");
      assert.equal((wr.meta as { textExcerpt?: string })?.textExcerpt, "p1r-minion-done", "the communicated result is intact after the failure");
      // The worker's EFFECT (the mission ran + closed) also survives:
      const fold = rig.presence.missionFoldProbe(String((rig.calls[0] as { missionId?: string }).missionId ?? ""));
      assert.equal(fold.kind === "known" ? fold.status : "", "CLOSED", "the worker's mission effect SURVIVES the later failure (the journal fold is CLOSED)");
    }
  } finally {
    for (const d of [dirOn, dirOff, dirFail]) rmSync(d, { recursive: true, force: true });
  }
});
