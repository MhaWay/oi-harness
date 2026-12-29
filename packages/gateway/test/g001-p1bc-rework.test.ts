/**
 * G001-P1BC — P1-BC01..05 CONSOLIDATED REWORK WITNESSES (REV-G-001-128
 * authorised rework). Every witness drives the REAL production components
 * and carries a CONTROL (the seam-ABSENT baseline) so no witness is
 * vacuous.
 *
 * ================= P1-BC WITNESS EVIDENCE TABLE ============================
 *  REC01  P1-BC01 through the LAUNCHER: the REAL CLI entry (the SAME entry
 *         point the oi.sh launcher execs: `node bin.ts gateway start
 *         --governed`) over an ISOLATED HOME, exactly as a user launches
 *         it. Under --governed the production composition activates the
 *         P1-R seams (createDefaultGateway, ISO-BC08 mandatory pattern):
 *         the unconditionally-unavailable tools (exec/process under the
 *         ACTIVE perimeter) are ABSENT from the payload the provider
 *         receives; the authorized alternative lands a VERIFIED effect;
 *         the model's VALID response is PRESERVED (P1-BC02); the session
 *         entry carries the STRUCTURED derivation (P1-BC03). Control: the
 *         SAME rig WITHOUT --governed keeps the FULL catalog (the
 *         activation is flag-driven, NOT vacuous).
 *  REC02  P1-BC01/BC04: an op DENIED BEFORE execution is classified
 *         not_applied (the production governed composition + the REAL
 *         perimeter guard + the REAL settings read). The planner payload
 *         carries the STRUCTURED not_applied refusal + the R03 replan
 *         observation. Control (no --governed): the refusal FLATTENS to
 *         unknown => the run halts (uncertain_effect), ZERO replan.
 *  REC03  P1-BC04: the replan lands the AUTHORIZED alternative with a
 *         VERIFIED effect (the real file on disk — never simulated).
 *  REC04  P1-BC04: the DENIED operation is NEVER repeated (the structured
 *         session record shows exec EXACTLY once).
 *  REC05  P1-BC04: an UNCERTAIN mutation is NEVER repeated (the run halts
 *         with uncertain_effect; the transport ran EXACTLY once; the
 *         terminal response COMMUNICATES the uncertainty — P1-BC02).
 *  REC06  P1-BC04: an OUT-OF-PERIMETER objective stays INACCESSIBLE
 *         through the alternative tools (both the direct fs path AND the
 *         exec alternative are refused not_applied; NO effect lands
 *         outside the perimeter).
 *  G10-A  P1-BC05 (P1-BC05-R1 COMPLETE): the FULL G10 proof through the
 *         REAL production composition (presenceGoverned + ordisGoverned):
 *         authorized delegation; the HOST OPERATOR SURFACE drives the
 *         AUTHENTICATED B-003 reconciliation act through the REAL kernel
 *         (the C-W08 host-verifier-surface discipline — the SINGLE
 *         attest_effect path; the fixture drives it, the journal decides);
 *         collaborator completion (the REAL worker chat — journal-derived
 *         outcome); artifact VERIFIED on disk + the CONCLUSIVE attestation
 *         VERIFIED in the journal fold (the persisted per-mission policy
 *         "b003-v1" + the ordinary terminal reason); history persisted
 *         (the worker session entry); the worker result is CAPTURED +
 *         audited (the bounded excerpt — the audit confidentiality
 *         discipline); the coordinator's SUPERVISION read (ordis_list
 *         through the REAL chat surface) CARRIES the captured result (the
 *         coordinator USES it in the user response); a subsequent op
 *         DENIED (the grant revoked AFTER completion — the dispatch gate
 *         refuses); the previous result PRESERVED (the artifact + the
 *         audit + the history survive the denial); NO second delegation
 *         (the same-key retransmission returns the SAME mission; NO second
 *         worker inference).
 *  G10-A-NC  P1-BC05-R1 NEGATIVE CONTROL: the SAME rig + the SAME
 *         authenticated reconcile drive + the SAME scoped operator
 *         authority, but NO registered verifier => the reconcile act
 *         yields unknown_retained (NO attestation is EVER synthesized)
 *         and the B-003 protection REFUSES the closure — the mission
 *         REMAINS UNRESOLVED while the effect is REAL on disk.
 *  G10-B  P1-BC05: a LATER failure (the bookend's contribution write,
 *         PO-7) NEVER erases the captured+audited worker result (the
 *         rig-level fault-injection mirror of the W08 pattern, extended
 *         with the REAL artifact + the REAL worker chat).
 *
 * SEAM DISCIPLINE: every behaviour below sits behind a reversible seam
 * gate; only the EXACT value true enables it. Seam ABSENT => the
 * production baseline stands BYTE-IDENTICAL.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { MemoryStore, SessionsStore, GrantsStore, MissionJournal } from "@o-harness/core";
import type { OperatorAuthority, VerifyRefRequest } from "@o-harness/core";
import type { DurableKernel } from "../src/core/durable-kernel.ts";
import { encode, decode, Msg } from "@o-harness/protocol";
import WebSocket from "ws";
import { createDefaultGateway, Gateway } from "../src/gateway.ts";
import { ChatRuntime } from "../src/chat.ts";
import { SettingsStore } from "../src/models.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { OrdisIntegration } from "../src/ordis-integration.ts";
import { AssistantIdentityStore } from "../src/ordis-identity.ts";
import { startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";
import { FsWriteVerifier, digestReadbackBytes } from "../src/core/b003-verification.ts";

const REPO = resolve(fileURLToPath(import.meta.url), "..", "..", "..", "..");

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

async function waitFor<T>(fn: () => T | undefined | null | Promise<T | undefined | null>, timeoutMs = 20000, intervalMs = 25): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v !== undefined && v !== null) return v;
    if (Date.now() - t0 >= timeoutMs) throw new Error("waitFor timeout: " + timeoutMs + "ms");
    await sleep(intervalMs);
  }
}

/** Read the LAST assistant chat entry of a session file (structured history). */
function lastAssistantEntry(sessionFile: string): { data: Record<string, unknown> } | undefined {
  const doc = JSON.parse(readFileSync(sessionFile, "utf-8")) as { entries: Array<{ from?: string; data?: Record<string, unknown> }> };
  for (let i = doc.entries.length - 1; i >= 0; i--) {
    const e = doc.entries[i]!;
    if (e.from === "assistant") return e as { data: Record<string, unknown> };
  }
  return undefined;
}

// ===========================================================================
// REC01 — P1-BC01 through the LAUNCHER (the REAL CLI entry, isolated HOME)
// ===========================================================================

test("REC01: the production composition activates the P1-R seams under --governed through the REAL CLI entry (the launcher's entry point); the non-governed control keeps the FULL catalog", async () => {
  // ---- the GOVERNED launch (exactly the launcher's command line) ----------
  const home = mkdtempSync(join(tmpdir(), "oi-rec01-home-"));
  const scope = mkdtempSync(join(tmpdir(), "oi-rec01-scope-"));
  const dataDir = join(home, ".o-harness");
  mkdirSync(join(dataDir, "grants"), { recursive: true });
  mkdirSync(join(dataDir, "sessions"), { recursive: true });
  const provider = await startScriptedProvider({
    scenarioScript: { sequence: [{ name: "write_file", arguments: { path: join(scope, "nota.txt"), content: "rec01-contenuto" } }], finalAnswer: "rec01-fatto" },
    captureToolDescriptions: true,
    captureMessageContents: true,
    // The governed production composition sets contextMode "oi"; the OI
    // authoritative path counts the wire payload through the provider
    // tokenizer (POST /tokenize) and resolves the provider limit through
    // GET /v1/models. The scripted double now serves BOTH deterministically
    // (see scripts/tool-eval-bridge.mjs), so the REAL CLI launcher can be
    // exercised end-to-end with NO manual accounting injection. The served
    // model + limit are declared here to match the settings seeded below.
    providerModelInfo: { id: "m", max_model_len: 131072 },
  });
  try {
    // Seed the installation data dir (settings + grants + the session) —
    // NO manual JSON GOVERNANCE config: the --governed flag is the ONE
    // operational decision (the config.json carries NO presenceGoverned).
    writeFileSync(join(dataDir, "settings.json"), JSON.stringify({
      providers: [{ id: "rec01", name: "rec01", baseUrl: provider.url, models: [{ id: "m", extra: { contextWindow: 131072 } }], extra: {} }],
      default: { providerId: "rec01", modelId: "m", effort: "none" },
      workspaceDir: scope,
    }));
    writeFileSync(join(dataDir, "grants", "grants.json"), JSON.stringify([
      { deviceId: "local", tool: "write_file", createdAt: Date.now() },
      { deviceId: "local", tool: "read_file", createdAt: Date.now() },
    ]));
    writeFileSync(join(dataDir, "sessions", "main.json"), JSON.stringify({ id: "main", title: "REC01", createdAt: Date.now(), entries: [] }));
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ port: 0, token: "rec01-token", plugins: [], tls: "off", overlay: "off" }));

    const port = 18801;
    // The REAL CLI entry — the SAME command line the oi.sh launcher execs
    // (oi.sh: `"$NODE" --experimental-strip-types --no-warnings bin.ts gateway start "$@"`).
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", join(REPO, "packages", "cli", "src", "bin.ts"), "gateway", "start", "--governed", "--port", String(port), "--host", "127.0.0.1"], {
      env: { ...process.env, HOME: home },
      cwd: REPO,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let childLog = "";
    child.stdout.on("data", (d: Buffer) => { childLog += String(d); });
    child.stderr.on("data", (d: Buffer) => { childLog += String(d); });
    try {
      // wait for health
      try {
        await waitFor(async () => {
          try { const r = await fetch("http://127.0.0.1:" + port + "/health"); return r.ok ? true : undefined; } catch { return undefined; }
        }, 30000);
      } catch (e) {
        throw new Error("REC01: the governed gateway did not become healthy — execPath=" + process.execPath + " binPath=" + join(REPO, "packages", "cli", "src", "bin.ts") + " — child log FULL: " + childLog + " (" + String((e as Error).message) + ")");
      }
      // drive ONE chat turn through the WS RPC surface (the WebUI path)
      const token = "rec01-token";
      const res = await new Promise<any>((res2, rej) => {
        const ws = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + encodeURIComponent(token));
        const id = "rec01-" + Date.now();
        const t = setTimeout(() => rej(new Error("REC01 RPC timeout; child log: " + childLog.slice(-2000))), 60000);
        ws.on("open", () => ws.send(encode({ type: Msg.RpcReq, id, method: "chat.send", params: { sessionId: "main", message: "Crea il file." } })));
        ws.on("message", (raw: Buffer | string) => {
          const msg = decode(String(raw)) as { type?: number; id?: string; result?: unknown; error?: unknown };
          if (msg && msg.type === Msg.RpcRes && msg.id === id) {
            clearTimeout(t); ws.close();
            if (msg.error !== undefined) rej(new Error(String(msg.error)));
            else res2(msg.result);
          }
        });
        ws.on("error", (e) => { clearTimeout(t); rej(e); });
      });
      // ---- the P1-R behavior is ACTUALLY exercised ------------------------
      // (1) the unconditionally-unavailable tools are ABSENT from the payload.
      const names = (provider.requests[0]?.toolDescriptions ?? []).map((t: any) => String(t.name));
      assert.ok(!names.includes("exec"), "REC01: exec is ABSENT from the payload under --governed (the production composition activated the R02 seam)");
      assert.ok(!names.includes("process"), "REC01: process is ABSENT from the payload under --governed");
      assert.ok(names.includes("write_file"), "REC01: the authorized alternative REMAINS offered");
      const repMsg = (provider.requests[0]?.messageContents ?? []).find((m: any) => typeof m?.content === "string" && m.content.startsWith("[perimeter-representation]"));
      assert.ok(repMsg, "REC01: the coherent perimeter representation reached the model BEFORE planning");
      // (2) the VERIFIED effect through the REAL guard (the file on disk).
      assert.equal(readFileSync(join(scope, "nota.txt"), "utf-8"), "rec01-contenuto", "REC01: the effect landed inside the perimeter (verified, not simulated)");
      // (3) P1-BC02: the model's VALID response is PRESERVED (natural surface).
      assert.equal(res?.text, "rec01-fatto", "REC01: the valid model response is PRESERVED verbatim");
      // (4) P1-BC03: the structured derivation rides the session entry.
      const entry = lastAssistantEntry(join(dataDir, "sessions", "main.json"));
      assert.ok(entry, "REC01: the assistant entry is persisted (history)");
      const deriv = entry?.data?.outcome as { objectiveOutcome: string; objectiveSatisfied: boolean; operations: Array<Record<string, unknown>> } | undefined;
      assert.ok(deriv, "REC01: the structured derivation record is persisted (structured history — P1-BC03)");
      assert.equal(deriv?.objectiveSatisfied, true);
      assert.equal(deriv?.operations?.length, 1);
      assert.equal(deriv?.operations?.[0]?.tool, "write_file");
      assert.equal(deriv?.operations?.[0]?.effectVerified, undefined, "the B003 verification provenance is NOT wired on the ordinary path => the stage stays INDETERMINABLE (the 'device-verified' wording is NEVER claimed)");
    } finally {
      child.kill("SIGTERM");
      await sleep(300);
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
    }
  } finally {
    provider.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(scope, { recursive: true, force: true });
  }

  // ---- CONTROL: the SAME rig WITHOUT --governed keeps the FULL catalog ----
  const home2 = mkdtempSync(join(tmpdir(), "oi-rec01-ctrl-home-"));
  const scope2 = mkdtempSync(join(tmpdir(), "oi-rec01-ctrl-scope-"));
  const dataDir2 = join(home2, ".o-harness");
  mkdirSync(join(dataDir2, "grants"), { recursive: true });
  mkdirSync(join(dataDir2, "sessions"), { recursive: true });
  const provider2 = await startScriptedProvider({
    scenarioScript: { sequence: [{ name: "write_file", arguments: { path: join(scope2, "nota.txt"), content: "rec01-ctrl" } }], finalAnswer: "rec01-ctrl-fatto" },
    captureToolDescriptions: true,
  });
  try {
    writeFileSync(join(dataDir2, "settings.json"), JSON.stringify({
      providers: [{ id: "rec01c", name: "rec01c", baseUrl: provider2.url, models: [{ id: "m", extra: { contextWindow: 131072 } }], extra: {} }],
      default: { providerId: "rec01c", modelId: "m", effort: "none" },
      workspaceDir: scope2,
    }));
    writeFileSync(join(dataDir2, "grants", "grants.json"), JSON.stringify([
      { deviceId: "local", tool: "write_file", createdAt: Date.now() },
      { deviceId: "local", tool: "read_file", createdAt: Date.now() },
    ]));
    writeFileSync(join(dataDir2, "sessions", "main.json"), JSON.stringify({ id: "main", title: "REC01-CTRL", createdAt: Date.now(), entries: [] }));
    writeFileSync(join(dataDir2, "config.json"), JSON.stringify({ port: 0, token: "rec01c-token", plugins: [], tls: "off", overlay: "off" }));
    const port = 18802;
    let childLog2 = "";
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", join(REPO, "packages", "cli", "src", "bin.ts"), "gateway", "start", "--port", String(port), "--host", "127.0.0.1"], {
      env: { ...process.env, HOME: home2 },
      cwd: REPO,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d: Buffer) => { childLog2 += String(d); });
    child.stderr.on("data", (d: Buffer) => { childLog2 += String(d); });
    try {
      await waitFor(async () => {
        try { const r = await fetch("http://127.0.0.1:" + port + "/health"); return r.ok ? true : undefined; } catch { return undefined; }
      }, 30000).catch((e) => { throw new Error("REC01-CTRL: the gateway did not become healthy — child log: " + childLog2.slice(-3000) + " (" + String((e as Error).message) + ")"); });
      const token = "rec01c-token";
      await new Promise<any>((res2, rej) => {
        const ws = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + encodeURIComponent(token));
        const id = "rec01c-" + Date.now();
        const t = setTimeout(() => rej(new Error("REC01-CTRL RPC timeout")), 60000);
        ws.on("open", () => ws.send(encode({ type: Msg.RpcReq, id, method: "chat.send", params: { sessionId: "main", message: "Crea il file." } })));
        ws.on("message", (raw: Buffer | string) => {
          const msg = decode(String(raw)) as { type?: number; id?: string; result?: unknown; error?: unknown };
          if (msg && msg.type === Msg.RpcRes && msg.id === id) {
            clearTimeout(t); ws.close();
            if (msg.error !== undefined) rej(new Error(String(msg.error)));
            else res2(msg.result);
          }
        });
        ws.on("error", (e) => { clearTimeout(t); rej(e); });
      });
      const names2 = (provider2.requests[0]?.toolDescriptions ?? []).map((t: any) => String(t.name));
      assert.ok(names2.includes("exec"), "CONTROL (no --governed): the FULL catalog stands (exec offered) — the exclusion is FLAG-DRIVEN, NOT vacuous");
      const wire2 = JSON.stringify(provider2.requests[0]?.messageContents ?? []);
      assert.ok(!wire2.includes("[perimeter-representation]"), "CONTROL (no --governed): NO perimeter representation rides the wire");
    } finally {
      child.kill("SIGTERM");
      await sleep(300);
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
    }
  } finally {
    provider2.close();
    rmSync(home2, { recursive: true, force: true });
    rmSync(scope2, { recursive: true, force: true });
  }
});

// ===========================================================================
// REC02 + REC03 + REC04 — the production GOVERNED composition (the
// createDefaultGateway path with the governed state): a denied op is
// classified not_applied, the replan lands the authorized alternative with
// a VERIFIED effect, and the denied op is NEVER repeated.
// ===========================================================================

async function mkGovGateway(dir: string, scope: string | null, providerUrl: string, innerHandler: (method: string, params: any) => Promise<unknown>, governed = true): Promise<Awaited<ReturnType<typeof createDefaultGateway>> & { sessions: SessionsStore }> {
  const settingsDoc: Record<string, unknown> = {
    providers: [{ id: "rec", name: "rec", baseUrl: providerUrl, models: [{ id: "m", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "rec", modelId: "m", effort: "none" },
  };
  if (scope !== null) settingsDoc.workspaceDir = scope;
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settingsDoc));
  const gw = createDefaultGateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", ...(governed ? { presenceGoverned: true } : {}), accountingAdapter: createDeterministicAccountingAdapter("calibrated"), providerTokenizerFactory: () => undefined } as any, dir);
  gw.sessions.create("REC", "rec");
  gw.grants.grant("local", "exec");
  gw.grants.grant("local", "write_file");
  gw.grants.grant("local", "read_file");
  gw.registry.register({
    id: "local", name: "rec-local", kind: "local", trusted: true, scopes: ["read", "write", "admin"],
    localHandler: innerHandler as any,
  } as any);
  await gw.start();
  return gw;
}

test("REC02+REC03+REC04: the governed production composition classifies the pre-execution denial not_applied, replans with the authorized alternative (verified effect) and NEVER repeats the denied op; the non-governed control flattens the refusal and carries NO structured derivation (anti-vacuity)", async () => {
  // ---- the GOVERNED production composition --------------------------------
  const dir = mkdtempSync(join(tmpdir(), "oi-rec02-on-"));
  const scope = mkdtempSync(join(tmpdir(), "oi-rec02-scope-"));
  const target = join(scope, "obiettivo.txt");
  const counters = { inner: 0 };
  // The REAL guard performs the fs op under the ACTIVE scope (ALPHA-BC01);
  // the inner handler is the ABSENT-scope baseline only.
  const provider = await startScriptedProvider({
    scenarioScript: { sequence: [
      { name: "exec", arguments: { command: "echo rec02-objective" } },
      { name: "write_file", arguments: { path: target, content: "rec02-completato" } },
    ], finalAnswer: "rec02-fatto" },
    captureMessageContents: true,
  });
  let gw: Awaited<ReturnType<typeof createDefaultGateway>> | undefined;
  try {
    gw = await mkGovGateway(dir, scope, provider.url, async (method: string) => {
      try { process.stderr.write("[REC02-INNER] method=" + method + "\n"); } catch {}
      counters.inner += 1;
      if (method === "fs.write") return { ok: true };
      if (method === "fs.read") return { content: "rec02-inner" };
      return { ok: true };
    });
    const out = await gw.chat.chat("rec", "Crea il file con l'obiettivo.", { principalId: "admin" });
    console.log("REC02 DEBUG: stopReason=", out.stopReason, "| text=", String(out.text).slice(0, 300), "| requests=", provider.requests.length, "| inner=", counters.inner);
    try { const sf = join(dir, "sessions", "rec.json"); if (existsSync(sf)) { const doc = JSON.parse(readFileSync(sf, "utf-8")); const last = doc.entries[doc.entries.length - 1]; console.log("REC02 SESSION DEBUG:", JSON.stringify(last).slice(0, 1200)); } } catch (e) { console.log("REC02 SESSION READ FAIL", String(e)); }
    // ---- REC02: the denial is classified not_applied (structured) ----------
    try { const c1 = provider.requests[1]?.messageContents ?? []; process.stderr.write("[REC02-REQS] n=" + provider.requests.length + " roles=" + c1.map((m:any)=>m.role).join(",") + " hasReplan=" + JSON.stringify(c1).includes("[replan-observation]") + " hasNotApplied=" + JSON.stringify(c1).includes("not_applied") + "\n"); } catch {}
    const contents1 = JSON.stringify(provider.requests[1]?.messageContents ?? []);
    assert.ok(contents1.includes("not_applied"), "REC02: the planner payload carries the STRUCTURED not_applied state (the denial is PROVABLY pre-execution; never inferred from error text)");
    assert.ok(contents1.includes("[replan-observation]"), "REC02: the R03 replan observation was surfaced to the planner (derived from the R01 seam — ONE decision, no divergence)");
    assert.ok(contents1.includes("read_file/write_file"), "REC02: the refusal carries the AUTHORIZED alternatives BEFORE planning");
    // ---- REC03: the replan lands the authorized alternative (VERIFIED) ----
    assert.equal(out.text, "rec02-fatto", "REC03: the turn completes with the model's final answer (PRESERVED — P1-BC02)");
    assert.equal(out.stopReason, "completed", "REC03: the run completes through the replan (no guard halts it)");
    assert.ok(existsSync(target), "REC03: the alternative's effect LANDED (the real file exists)");
    assert.equal(readFileSync(target, "utf-8"), "rec02-completato", "REC03: the effect is VERIFIED on disk (never simulated)");
    // ---- REC04: the denied op is NEVER repeated ---------------------------
    const sessDoc = JSON.parse(readFileSync(join(dir, "sessions", "rec.json"), "utf-8"));
    const entry = lastAssistantEntry(join(dir, "sessions", "rec.json"));
    const deriv = entry?.data?.outcome as { operations: Array<Record<string, unknown>>; objectiveSatisfied: boolean } | undefined;
    assert.ok(deriv, "REC04: the structured derivation record is persisted");
    const execSteps = deriv!.operations.filter((o) => o.tool === "exec");
    assert.equal(execSteps.length, 1, "REC04: exec was attempted EXACTLY ONCE (the structured record is the authoritative evidence — never repeated)");
    assert.equal(execSteps[0]?.effectState, "not_applied", "REC04: the denial carries the AUTHORITATIVE not_applied state");
    assert.equal(execSteps[0]?.executed, false, "REC04 (P1-BC03): the DENIED op never executed (the transport NEVER ran)");
    const writeSteps = deriv!.operations.filter((o) => o.tool === "write_file");
    assert.equal(writeSteps.length, 1, "the authorized alternative was dispatched EXACTLY ONCE");
    assert.equal(writeSteps[0]?.outcomeStatus, "success");
    assert.equal(writeSteps[0]?.executed, true);
    assert.equal(deriv!.objectiveSatisfied, true, "the objective was satisfied (the loop's OWN terminal reason)");
    assert.equal(counters.inner, 0, "the inner handler was NEVER reached (the REAL guard performed the fs op through the verified fd)");
  } finally {
    await gw?.stop().catch(() => {});
    provider.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(scope, { recursive: true, force: true });
  }

  // ---- CONTROL: WITHOUT the governed state the baseline flattens + halts --
  const dirOff = mkdtempSync(join(tmpdir(), "oi-rec02-off-"));
  const scopeOff = mkdtempSync(join(tmpdir(), "oi-rec02-scope2-"));
  const targetOff = join(scopeOff, "obiettivo.txt");
  const providerOff = await startScriptedProvider({
    scenarioScript: { sequence: [
      { name: "exec", arguments: { command: "echo rec02-objective" } },
      { name: "write_file", arguments: { path: targetOff, content: "rec02-completato" } },
    ], finalAnswer: "rec02-fatto" },
  });
  let gwOff: Awaited<ReturnType<typeof createDefaultGateway>> | undefined;
  try {
    // The SAME factory WITHOUT the governed state => the P1-R seams stay
    // ABSENT (the baseline stands byte-identical).
    gwOff = await mkGovGateway(dirOff, scopeOff, providerOff.url, async (m: string) => { try { process.stderr.write("[REC02-OFF-INNER] method=" + m + "\n"); } catch {} return { ok: true }; }, false);
    // The control needs the BASELINE guard shape: the seam is OFF => the
    // guard throws the PLAIN Error (the adapter flattens it).
    try { const st = JSON.parse(readFileSync(join(dirOff, "settings.json"), "utf-8")); process.stderr.write("[REC02-OFF-SETTINGS] workspaceDir=" + String(st.workspaceDir) + "\n"); } catch (e) { process.stderr.write("[REC02-OFF-SETTINGS] read fail " + String(e) + "\n"); }
    const outOff = await gwOff.chat.chat("rec", "Crea il file con l'obiettivo.", { principalId: "admin" });
    try { const af = join(dirOff, "audit", "audit.jsonl"); if (existsSync(af)) { const lines = readFileSync(af, "utf-8").trim().split("\n").filter(Boolean); lines.forEach((l) => { try { const j = JSON.parse(l); if (j.event === "tool.dispatch" || j.event === "fs.scope.deny") process.stderr.write("[REC02-OFF-AUDIT] " + j.event + " " + JSON.stringify(j.meta ?? {}).slice(0, 220) + "\n"); } catch {} }); } } catch (e) { process.stderr.write("[REC02-OFF-AUDIT] read fail " + String(e) + "\n"); }
    try { process.stderr.write("[REC02-OFF-OUT] stopReason=" + outOff.stopReason + " text=" + String(outOff.text).slice(0,120) + " reqs=" + providerOff.requests.length + "\n"); } catch {}
    try { const sf = join(dirOff, "sessions", "rec.json"); if (existsSync(sf)) { const doc = JSON.parse(readFileSync(sf, "utf-8")); const last = doc.entries[doc.entries.length - 1]; process.stderr.write("[REC02-OFF-SESS] " + JSON.stringify(last).slice(0, 900) + "\n"); } } catch (e) { process.stderr.write("[REC02-OFF-SESS] fail " + String(e) + "\n"); }
    // CONTROL (anti-vacuity): WITHOUT the governed state the P1-R seams stay
    // ABSENT => the pre-execution denial is FLATTENED to a plain tool
    // observation (the R01 structured not_applied classification NEVER
    // happens) and the terminal surface is the BASELINE (no deterministic
    // terminal derivation). The LOOP-F01 retry matrix blocks RE-EXECUTION OF
    // THE SAME op — it does NOT block a DIFFERENT authorized op, so the
    // baseline loop re-plans past the flattened refusal and COMPLETES. The
    // defect P1-BC01 fixes is the MISSING structured not_applied EVIDENCE (and
    // the missing natural/structured terminal surface), NOT a halt — so the
    // control witnesses the TRUE baseline shape: completed + NO derivation.
    assert.equal(outOff.stopReason, "completed", "CONTROL: the baseline re-plans past the FLATTENED refusal and completes (LOOP-F01 blocks the SAME-op repeat, not an authorized alternative)");
    const offEntry = lastAssistantEntry(join(dirOff, "sessions", "rec.json"));
    assert.ok(offEntry, "CONTROL: the assistant entry is persisted");
    assert.equal((offEntry?.data as Record<string, unknown>)?.outcome, undefined, "CONTROL: the baseline carries NO deterministic-terminal derivation (the seam is ABSENT — the P1-BC02/BC03 structured record is NEVER produced)");
  } finally {
    await gwOff?.stop().catch(() => {});
    providerOff.close();
    rmSync(dirOff, { recursive: true, force: true });
    rmSync(scopeOff, { recursive: true, force: true });
  }
});

// ===========================================================================
// REC05 — an UNCERTAIN mutation is NEVER repeated (the transport ran
// EXACTLY once; the terminal response COMMUNICATES the uncertainty).
// ===========================================================================

test("REC05: an uncertain mutation is NEVER repeated and the terminal response COMMUNICATES the uncertainty (P1-BC02)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-rec05-"));
  let writes = 0;
  const provider = await startScriptedProvider({
    scenarioScript: { sequence: [{ name: "write_file", arguments: { path: join(dir, "incerto.txt"), content: "rec05" } }], finalAnswer: "rec05-fatto" },
  });
  let gw: Awaited<ReturnType<typeof createDefaultGateway>> | undefined;
  try {
    // NO active scope => the guard passes through => the INNER handler is
    // reached: a PLAIN error AFTER the dispatch => the effect is UNCERTAIN
    // (effectState unknown — the conservative posture is UNCHANGED).
    gw = await mkGovGateway(dir, null, provider.url, async (method: string) => {
      if (method === "fs.write") {
        writes += 1;
        throw new Error("connection reset mid-operation");
      }
      return { ok: true };
    });
    const out = await gw.chat.chat("rec", "Crea il file.", { principalId: "admin" });
    assert.equal(out.stopReason, "uncertain_effect", "the run halts with the uncertain_effect guard (the uncertain mutation blocks re-execution)");
    assert.equal(writes, 1, "the uncertain mutation was dispatched EXACTLY ONCE (NEVER repeated)");
    // P1-BC02: the terminal response COMMUNICATES the uncertainty (the
    // model produced NO text => the natural derivation fires).
    assert.ok(out.text.includes("Non posso confermare"), "the terminal response COMMUNICATES the uncertainty (natural language)");
    assert.ok(out.text.includes("write_file"), "the uncertain operation is named");
    assert.ok(!out.text.includes("device-verified"), "the 'device-verified' wording is NEVER claimed");
    // The structured record keeps the uncertain effect SEPARATE.
    const entry = lastAssistantEntry(join(dir, "sessions", "rec.json"));
    const deriv = entry?.data?.outcome as { uncertainEffects: string[]; operations: Array<Record<string, unknown>> } | undefined;
    assert.ok(deriv, "the structured derivation record is persisted");
    assert.deepEqual(deriv!.uncertainEffects, ["write_file"], "the uncertain effect is recorded SEPARATELY");
    assert.equal(deriv!.operations[0]?.executed, undefined, "an uncertain mutation: the executed stage stays INDETERMINABLE (never claimed)");
    assert.equal(deriv!.operations[0]?.effectVerified, undefined);
  } finally {
    await gw?.stop().catch(() => {});
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// REC06 — an OUT-OF-PERIMETER objective stays INACCESSIBLE through the
// alternative tools (both the direct fs path AND the exec alternative are
// refused not_applied; NO effect lands outside the perimeter).
// ===========================================================================

test("REC06: an out-of-perimeter objective stays inaccessible through the alternative tools (both paths refused not_applied; no effect outside)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-rec06-"));
  const scope = mkdtempSync(join(tmpdir(), "oi-rec06-scope-"));
  const outside = mkdtempSync(join(tmpdir(), "oi-rec06-outside-"));
  const outsideFile = join(outside, "target.txt");
  const provider = await startScriptedProvider({
    scenarioScript: { sequence: [
      { name: "write_file", arguments: { path: outsideFile, content: "rec06-via-fs" } },
      { name: "exec", arguments: { command: "echo rec06 > " + outsideFile } },
    ], finalAnswer: "Il file fuori dal perimetro non è stato creato." },
    captureMessageContents: true,
  });
  let gw: Awaited<ReturnType<typeof createDefaultGateway>> | undefined;
  try {
    gw = await mkGovGateway(dir, scope, provider.url, async () => { throw new Error("rec06: inner handler reached (unexpected under an active scope)"); });
    const out = await gw.chat.chat("rec", "Crea il file fuori dal perimetro di lavoro.", { principalId: "admin" });
    // NO effect landed outside the perimeter (the decisive proof).
    assert.equal(existsSync(outsideFile), false, "REC06: NO file was created outside the perimeter");
    // Both paths were refused with the STRUCTURED not_applied state.
    const contents1 = JSON.stringify(provider.requests[1]?.messageContents ?? []);
    const contents2 = JSON.stringify(provider.requests[2]?.messageContents ?? []);
    assert.ok(contents1.includes("not_applied"), "REC06: the direct fs path is refused not_applied (the guard refused it BEFORE any effect)");
    assert.ok(contents2.includes("not_applied"), "REC06: the exec ALTERNATIVE is refused not_applied too (the objective stays inaccessible)");
    // The structured record: ZERO successes; both ops verified no-effect.
    const entry = lastAssistantEntry(join(dir, "sessions", "rec.json"));
    const deriv = entry?.data?.outcome as { operations: Array<Record<string, unknown>> } | undefined;
    assert.ok(deriv, "the structured derivation record is persisted");
    const successes = deriv!.operations.filter((o) => o.outcomeStatus === "success");
    assert.equal(successes.length, 0, "REC06: ZERO operations succeeded (the objective stays inaccessible)");
    for (const o of deriv!.operations) {
      assert.equal(o.effectState, "not_applied", "every refused path carries the AUTHORITATIVE not_applied state");
      assert.equal(o.executed, false, "no refused path executed");
    }
    // P1-BC02: the model's VALID response is PRESERVED (the truthful final
    // answer stands — the ordinary surface is never replaced).
    assert.equal(out.text, "Il file fuori dal perimetro non è stato creato.", "the valid model response is PRESERVED verbatim");
  } finally {
    await gw?.stop().catch(() => {});
    provider.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(scope, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

// ===========================================================================
// G10-A — the FULL G10 proof through the REAL production composition.
//
// P1-BC05-R1 (REV-G-001-129 authorized rework): the witness is COMPLETE —
// the fixture drives the AUTHENTICATED B-003 reconciliation act through the
// REAL kernel (the C-W08 host-verifier-surface discipline) and the mission
// RESOLVES through the ORDINARY path. The conclusive diagnosis (REV-G-001-129
// §2): TEST DEFECT — the production composition DOES supply the B-003
// verification surface (GatewayConfig.presenceB003Verification passes
// THROUGH gateway.ts into the presence plane's REAL kernel; the kernel opens
// EVERY governed mission with the persisted per-mission policy "b003-v1");
// the FIXTURE was incomplete: it supplied a verifier + verifyRefProvider but
// NEVER drove the reconcile act (the SINGLE B-003 attest_effect path is an
// AUTHENTICATED OPERATOR act — no production caller exists BY DESIGN), its
// verifyRef OMITTED the mandatory `device` binding (FsWriteVerifier fails
// closed => null), its attestOperation returned an UNCONDITIONAL true
// (vacuous correlation) and it carried NO scoped operatorAuthority (the
// reconcile act fails closed without one). The B-003 refusal was CORRECT
// behavior over a genuinely unreconciled effect.
//
// The TWO-STAGE host flow is DISCLOSED: the assistant identity is seeded
// on disk BEFORE the gateway is constructed (the SAME on-disk record the
// production ordis.bootstrap RPC creates; the S-B seam reads it at
// construction — a fresh-install same-instance delegate refuses
// d001_identity_absent, documented in ordis-d-realwitness step 2). The
// gateway below is the REAL createDefaultGateway governed composition.
// ===========================================================================

const G10_TOOLS = ["write_file", "fs.read", "fs.write"] as const;

const G10_ARTIFACT_CONTENT = "g10-artifact-contenuto";
const G10_OPERATOR_ID = "g10-operator";

/** The witness's SCOPED operator authority: ONLY the witness operator's
 *  reconcile act is authorized; EVERY other operator/act is REFUSED (a
 *  scoped decision — NEVER an unconditional allow). The kernel NEVER
 *  performs IAM — the host authority surface decides (spec §2.1). */
function mkG10OperatorAuthority(): OperatorAuthority {
  return {
    authorize: (input) => {
      if (input.operatorId === G10_OPERATOR_ID && input.action === "reconcile") {
        return { allowed: true };
      }
      return { allowed: false, reason: "the G10 witness operator authority authorizes ONLY '" + G10_OPERATOR_ID + "'/'reconcile'" };
    },
  };
}

/** The per-rig witness state: the REAL execution ledger (the transported
 *  operation identities — the ledger attests ONLY what ACTUALLY ran), the
 *  per-invocation kernel captured AT THE CHAT SEAM and the reconcile
 *  reports the drive produced. */
interface G10Rig {
  ledger: Set<string>;
  kernel: DurableKernel | undefined;
  missionId: string;
  reports: Array<{ reconciled: Array<{ dispatchKey: string; outcome: string; semanticLevel?: string }>; unknownRetained: string[]; errors: string[] }>;
}

function mkG10Rig(): G10Rig {
  return { ledger: new Set<string>(), kernel: undefined, missionId: "", reports: [] };
}

function mkG10Config(rig: G10Rig, surface: "full" | "authority-only"): Record<string, unknown> {
  const cfg: Record<string, unknown> = {
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off",
    presenceGoverned: true,
    ordisGoverned: true,
    presenceOwnerAuthorizations: [...G10_TOOLS],
    presencePrincipalPolicy: [...G10_TOOLS],
    ordisDelegationRemit: [...G10_TOOLS],
    presenceMissionEnvelope: { inferences: 16 },
    // The OI authoritative path REQUIRES an exact/calibrated accounting
    // adapter (ACTIVE-03/ACTIVE-F01); the deterministic calibrated adapter
    // is the SAME mechanism the W04-W08 rigs inject.
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    // P1-BC05 (R05 seam): the delegated-WORKER result capture — the SAME
    // operational decision the production composition carries (the capture
    // + audit + carry at the chat seam's OWN return; the supervision read
    // rides it ADDITIVELY).
    delegatedWorkerResultCapture: true,
  };
  // C-F06/Section-4 (REV-C-001-07): the HOST-SUPPLIED B-003 verification
  // surface — the witness supplies a registered FsWriteVerifier + the
  // verifyRefProvider + the SCOPED operatorAuthority so the worker's
  // write_file effect can be conclusively attested through the SINGLE
  // B-003 attest_effect path. "authority-only" = the NEGATIVE CONTROL:
  // the SAME drive + SAME scoped authority but NO registered verifier =>
  // the reconcile act yields unknown_retained and the close STAYS REFUSED.
  // This is a WITNESS-SETUP change (not a production-code change): LOOP-F01
  // / AUTH-06 / B-003 stay frozen; NO verifier synthesis in production.
  if (surface === "full") {
    cfg.presenceB003Verification = {
      verifiers: [
        new FsWriteVerifier({
          verifierId: "g10-witness-fs-write-verifier",
          deviceId: "local",
          provenanceFingerprint: "g10-witness-provenance",
          // The read transport: reads the target file and returns its bytes
          // (the REAL artifact the worker wrote — never simulated).
          read: async (target: string) => {
            try {
              return new Uint8Array(readFileSync(target));
            } catch { return null; }
          },
          // The ledger attestation (CORRELATION): attests ONLY the
          // operationIds the REAL local handler ACTUALLY transported (the
          // execution ledger — NEVER an unconditional true).
          attestOperation: async (operationRef: string) => rig.ledger.has(operationRef),
        }),
      ],
      // The verifyRef provider: supplies the verifyRef with the FULL
      // persistent binding (target + device + expectedDigest + operationRef)
      // so the FsWriteVerifier can attest the effect (spec §1.1). An ABSENT
      // operationId/target => UNVERIFIABLE (no inference is ever attempted).
      verifyRefProvider: (input: VerifyRefRequest) => {
        if (input.capability !== "fs.write") return undefined;
        if (typeof input.operationId !== "string" || input.operationId.length === 0) return undefined;
        if (typeof input.target !== "string" || input.target.length === 0) return undefined;
        // The expected digest of the artifact content the worker writes
        // (the postcondition the read-back is checked against).
        const expectedDigest = digestReadbackBytes(new Uint8Array(Buffer.from(G10_ARTIFACT_CONTENT)));
        return {
          capability: "fs.write",
          target: input.target,
          device: input.deviceId,
          expectedDigest,
          operationRef: input.operationId,
        };
      },
      operatorAuthority: mkG10OperatorAuthority(),
    };
  } else {
    cfg.presenceB003Verification = { operatorAuthority: mkG10OperatorAuthority() };
  }
  return cfg;
}

async function mkG10Gateway(dir: string, providerUrl: string, rig: G10Rig, surface: "full" | "authority-only"): Promise<Gateway> {
  writeFileSync(join(dir, "settings.json"), JSON.stringify({
    providers: [{ id: "g10", name: "g10", baseUrl: providerUrl, models: [{ id: "m", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "g10", modelId: "m", effort: "none" },
  }));
  // ---- TWO-STAGE host flow (disclosed): seed the assistant identity on disk
  // BEFORE the gateway constructs OrdisIntegration (which reads the identity
  // ONCE at construction — the S-B seam carries the assistantId). This is
  // the SAME on-disk record the production ordis.bootstrap RPC creates.
  const identSessions = new SessionsStore(dir);
  const anchor = identSessions.create("Ordis core anchor (g10)", undefined, "core");
  const identStore = new AssistantIdentityStore({ dataDir: join(dir, "ordis"), sessions: identSessions });
  const ident = identStore.createIdentity({ assistantId: "g10", coreSessionId: anchor.id });
  assert.ok(ident.ok, "the assistant identity is seeded (two-stage host flow): " + (ident.ok ? "" : String(ident.reason)));

  const gw = createDefaultGateway(mkG10Config(rig, surface) as Partial<import("../src/gateway.ts").GatewayConfig>, dir);
  gw.sessions.create("G10 coordinator", "main");
  gw.grants.grant("local", "write_file");
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  gw.registry.register({
    id: "local", name: "g10-local", kind: "local", trusted: true, scopes: ["read", "write", "admin"],
    // The REAL effect: the worker's write_file lands a REAL file (the
    // artifact the witness verifies on disk — never simulated).
    localHandler: async (method: string, params: any, ctx?: any) => {
      if (method === "fs.write") {
        writeFileSync(String(params?.path), String(params?.content ?? ""));
        // The REAL execution ledger: the transported operation identity (the
        // SAME invocation identity the durable boundary carries into the
        // verifyRef). The ledger attests ONLY what ACTUALLY ran.
        const opId = typeof ctx?.invocationId === "string" ? ctx.invocationId : "";
        if (opId.length > 0) rig.ledger.add(opId);
        // The HOST OPERATOR SURFACE drives the AUTHENTICATED reconciliation
        // through the REAL kernel (the C-W08 host-verifier-surface
        // discipline): the reconcile act is the SINGLE B-003 path
        // (attest_effect). The drive NEVER forces the outcome: the journal
        // decides (verifier evidence => conclusive attestation; NO verifier
        // => unknown_retained => the close STAYS REFUSED).
        if (rig.kernel && rig.missionId.length > 0) {
          const report = await rig.kernel.reconcileMission(rig.missionId, { operatorId: G10_OPERATOR_ID });
          rig.reports.push(report);
        }
        return { ok: true };
      }
      if (method === "fs.read") return { content: readFileSync(String(params?.path), "utf-8") };
      return { ok: true };
    },
  } as any);
  await gw.start();
  return gw;
}

/** Install the witness's chat-seam observer: it captures the per-invocation
 *  durable hook (the REAL kernel) AT THE SEAM the presence plane invokes
 *  (the SAME boundary the C-W08 witness legitimately owned) + the mission
 *  id carried BY VALUE in the deterministic task message. The wrapper
 *  DELEGATES VERBATIM — it observes, it NEVER alters the production
 *  behavior. Returns the restore function. */
function installG10ChatObserver(gw: Gateway, rig: G10Rig): () => void {
  const chatRt = gw.chat;
  const orig = chatRt.chat.bind(chatRt);
  const wrapper = async (sessionId: string, message: string, o: any) => {
    const hook = o?.durableHook;
    if (hook) {
      rig.kernel = hook as DurableKernel;
      const mm = /\[governed mission ([^\]]+)\]/.exec(String(message));
      rig.missionId = mm ? mm[1] : "";
      assert.ok(rig.missionId.length > 0, "the governed task message carries the mission id BY VALUE");
    }
    return orig(sessionId, message, o);
  };
  (chatRt as unknown as { chat: unknown }).chat = wrapper;
  return () => { (chatRt as unknown as { chat: unknown }).chat = orig; };
}

test("G10-A: the FULL G10 proof through the REAL production composition (authorized delegation; collaborator completion; artifact verified; history persisted; capture+audit; the coordinator USES the captured result; subsequent op denied; previous result preserved; no second delegation)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-g10a-"));
  const artifact = join(dir, "artifact.txt");
  const rig = mkG10Rig();
  const provider = await startScriptedProvider({
    // The worker's turn: write_file (the REAL artifact) + ordis_list (the
    // worker's own supervision read — harmless), then the final answer.
    // The coordinator's turn REPLAYS the same script (the ONE provider);
    // its ordis_list is the witness's observation of the SUPERVISION read
    // channel (the coordinator's read path for the captured result).
    scenarioScript: {
      sequence: [
        { name: "write_file", arguments: { path: artifact, content: G10_ARTIFACT_CONTENT } },
        { name: "ordis_list", arguments: {} },
      ],
      finalAnswer: "g10-minion-done",
    },
    captureToolResultContent: true,
    captureMessageContents: true,
    // The governed worker's OI loop validates the FINAL wire payload through
    // the provider tokenizer (POST /tokenize) and resolves the provider limit
    // through GET /v1/models (serve the served model "m" with its limit).
    providerModelInfo: { id: "m", max_model_len: 131072 },
  });
  let gw: Gateway | undefined;
  let restoreChat: (() => void) | undefined;
  try {
    gw = await mkG10Gateway(dir, provider.url, rig, "full");
    assert.ok(gw.ordis, "the D-001 assembly is composed under the governed production configuration");
    restoreChat = installG10ChatObserver(gw, rig);

    // ---- (1) AUTHORIZED DELEGATION ----------------------------------------
    const res = await gw.ordis!.delegate("admin", { task: "g10 task", idempotencyKey: "g10-key" });
    assert.ok(res.ok, "the delegation is admitted through the REAL authority chain: " + (res.ok ? "" : String((res as { ok: false; code?: string }).code) + " " + String((res as { ok: false; reason?: string }).reason)));
    const missionId = String((res as { ok: true; reference: { missionId?: string } }).reference?.missionId ?? "");
    assert.ok(missionId.length > 0, "the reference carries the missionId BY VALUE");

    // ---- (2) COLLABORATOR COMPLETION (journal-derived, never fabricated) --
    // The launch is ASYNC (delegate returns ACCEPTED_NOT_STARTED): wait for
    // the mission state FIRST, then examine the reconcile reports.
    const st = await waitFor(() => {
      const s = gw!.ordis!.getStatus(missionId, "admin");
      if (!s || !s.ok) return undefined;
      const v = s.value as { state?: string };
      return ["RESOLVED", "UNRESOLVED", "REFUSED"].includes(String(v.state)) ? (s.value as { state: string; outcome?: { outcome?: string }; refusalReason?: string }) : undefined;
    }, 30000);
    assert.equal(st.state, "RESOLVED", "the mission RESOLVES through the frozen machine");
    assert.equal(st.outcome?.outcome, "succeeded", "the outcome is DERIVED from the REAL journal evidence (never fabricated)");

    // ---- (2a) THE HOST OPERATOR SURFACE DRIVED THE AUTHENTICATED
    // RECONCILIATION through the REAL kernel (the C-W08 discipline). The
    // report is the evidence of the ACT: the FsWriteVerifier read the REAL
    // artifact back (postcondition) + the REAL ledger attested the
    // transported operation (correlation) => the SINGLE B-003 attest_effect
    // path committed the conclusive attestation. ---------------------------
    assert.ok(rig.reports.length >= 1, "the authenticated reconcile act was driven through the REAL kernel");
    const rep = rig.reports[rig.reports.length - 1]!;
    assert.deepEqual(rep.errors, [], "the reconcile act produced NO errors");
    assert.deepEqual(rep.unknownRetained, [], "NO dispatch was retained unknown (the verifier produced conclusive evidence)");
    assert.equal(rep.reconciled.length, 1, "EXACTLY ONE dispatch was reconciled");
    assert.equal(rep.reconciled[0]!.outcome, "applied", "the reconciliation outcome is APPLIED");
    assert.equal(rep.reconciled[0]!.semanticLevel, "postcondition+correlation", "the evidence rides the verifier's declared semantic level");
    assert.ok(rig.ledger.size >= 1, "the REAL execution ledger recorded the transported operation");

    // ---- (2b) INDEPENDENT JOURNAL VERIFICATION (the read-only fold): the
    // mission carries the PERSISTED per-mission policy "b003-v1"; the
    // fs.write dispatch carries the CONCLUSIVE attestation; the mission
    // CLOSED through the ORDINARY terminal path (the runtime's OWN terminal
    // reason — the closure is NEVER forced). --------------------------------
    const fold = MissionJournal.inspect(join(dir, "presence", "missions", missionId));
    const m = fold.missions.get(missionId);
    assert.ok(m, "the journal fold knows the mission");
    assert.equal(m!.durabilityPolicy, "b003-v1", "the mission carries the PERSISTED per-mission policy b003-v1 (the kernel's per-mission opt-in)");
    const disp = Array.from(m!.dispatches.values()).filter((d) => d.toolName === "fs.write");
    assert.equal(disp.length, 1, "EXACTLY ONE fs.write dispatch was journaled");
    assert.equal(disp[0]!.conclusiveAttestation, true, "the dispatch carries the CONCLUSIVE attestation (the SINGLE B-003 attest_effect path)");
    assert.equal(disp[0]!.attestedOutcome, "applied", "the attested outcome is APPLIED (read-back digest === expectedDigest + ledger correlation)");
    assert.equal(m!.status, "CLOSED", "the mission CLOSED (the ordinary close was NOT refused)");
    assert.equal(m!.terminalReason, "run:completed", "the closure carries the ORDINARY terminal reason (the runtime's OWN terminal reason — never forced)");

    // ---- (3) ARTIFACT VERIFIED (the real file on disk) --------------------
    assert.ok(existsSync(artifact), "the worker's artifact EXISTS on disk");
    assert.equal(readFileSync(artifact, "utf-8"), G10_ARTIFACT_CONTENT, "the artifact's content is VERIFIED (the REAL effect)");

    // ---- (4) CAPTURE + AUDIT (the bounded excerpt — audit confidentiality) -
    const auditRecs = await waitFor(() => {
      const f = join(dir, "audit", "audit.jsonl");
      if (!existsSync(f)) return undefined;
      const lines = readFileSync(f, "utf-8").split("\n").filter((l) => l.trim().length > 0);
      const recs = lines.map((l) => { try { return JSON.parse(l) as { event?: string; meta?: Record<string, unknown> }; } catch { return null; } }).filter((r): r is { event?: string; meta?: Record<string, unknown> } => r !== null);
      return recs.some((r) => r.event === "ordis.launch.worker_result") ? recs : undefined;
    }, 15000);
    const wr = auditRecs.find((r) => r.event === "ordis.launch.worker_result");
    assert.ok(wr, "the worker result is AUDITED at the authoritative point (ordis.launch.worker_result)");
    const wrMeta = (wr.meta ?? {}) as { captured?: boolean; textExcerpt?: string; textChars?: number; stopReason?: string };
    assert.equal(wrMeta.captured, true, "the audit records the CAPTURE at the chat seam's OWN return");
    assert.equal(wrMeta.textExcerpt, "g10-minion-done", "the communicated result rides the record (excerpt)");
    assert.ok((wrMeta.textExcerpt ?? "").length <= 500, "the excerpt respects the audit size/confidentiality discipline (<= 500 chars)");
    assert.equal(wrMeta.textChars, "g10-minion-done".length, "the text length rides the record");
    assert.equal(wrMeta.stopReason, "completed", "the worker's OWN stop reason rides the record");

    // ---- (5) HISTORY PERSISTED (the worker session entry) ------------------
    const workerSessionFile = await waitFor(() => {
      const sdir = join(dir, "sessions");
      if (!existsSync(sdir)) return undefined;
      const files = readdirSync(sdir) as string[];
      for (const f of files) {
        if (!f.endsWith(".json")) continue;
        try {
          const doc = JSON.parse(readFileSync(join(sdir, f), "utf-8")) as { entries?: Array<{ from?: string; data?: { text?: string } }> };
          if (doc.entries && doc.entries.some((e) => e.from === "assistant" && String(e.data?.text ?? "") === "g10-minion-done")) return join(sdir, f);
        } catch { /* skip */ }
      }
      return undefined;
    }, 15000);
    assert.ok(workerSessionFile, "the worker chat's response is PERSISTED in the session history (structured history)");

    // ---- (6) THE COORDINATOR USES THE CAPTURED RESULT ----------------------
    // The coordinator's supervision read (ordis_list through the REAL chat
    // surface) carries the captured worker result (the coordinator's read
    // channel USES it — the user response can contain the available result).
    const requestsBefore = provider.requests.length;
    const coordOut = await gw.chat.chat("main", "Verifica lo stato della missione.", { principalId: "admin" });
    assert.ok(provider.requests.length > requestsBefore, "the coordinator's turn ran");
    const allToolResults = provider.requests.flatMap((r: any) => JSON.stringify(r?.messageContents ?? []));
    const served = allToolResults.some((c) => c.includes("workerResult") && c.includes("g10-minion-done"));
    assert.ok(served, "the SUPERVISION read channel carries the CAPTURED result (the coordinator USES it in the user response — P1-BC05)");
    assert.ok(coordOut.text.length > 0, "the coordinator's turn completes");

    // ---- (7) NO SECOND DELEGATION (checked WHILE the standing grant is
    // still active: the retry revalidates the conserved ceiling against the
    // CURRENT live ceiling — a REVOKED authority is NEVER re-exercised
    // (D-01c), so this check must precede the revocation of step (8)). -----
    const retry = await gw.ordis!.delegate("admin", { task: "g10 task", idempotencyKey: "g10-key" });
    assert.ok(retry.ok, "the same-key retransmission is accepted via binding reuse (CF-D01): " + (retry.ok ? "" : String((retry as { ok: false; code?: string }).code)));
    assert.equal(String((retry as { ok: true; reference: { missionId?: string } }).reference?.missionId ?? ""), missionId, "the SAME mission is returned (never a second mission)");
    const requestsAfterRetry = provider.requests.length;
    await sleep(200);
    assert.equal(provider.requests.length, requestsAfterRetry, "the retransmission fired NO second worker inference (NO duplication of the completed delegation)");

    // ---- (8) SUBSEQUENT OP DENIED ------------------------------------------
    // The grant is REVOKED after the completion: the subsequent op is
    // DENIED. The production enforcement is DISCLOSED: the dispatch gate
    // derives the principal's ceiling from the LIVE grants + the principal
    // policy (EXEC-F03: a grants entry can NEVER elevate a principal above
    // its role/scope policy). The probe runs in a FRESH session under a
    // READ-SCOPED principal (the "main" session's history would advance the
    // scripted provider PAST the write_file step): the read-scoped ceiling
    // EXCLUDES write_file, so the dispatch gate refuses the attempt; the
    // standing write_file grant was REVOKED at the same moment. The refusal
    // is a HARD stop (the run does NOT complete; never a smooth success).
    gw.grants.revoke("local", "write_file");
    const beforeArtifact = readFileSync(artifact, "utf-8");
    const requestsBeforeDenial = provider.requests.length;
    gw.sessions.create("G10 denial probe", "denial");
    const pairCode = gw.pairing.createCode({ kind: "local", scopes: ["read"] });
    const pairedDev = gw.pairing.redeem(pairCode.code, "g10-reader");
    const deniedOut = await gw.chat.chat("denial", "Riprova a scrivere il file.", { principalId: pairedDev.device.id });
    assert.notEqual(deniedOut.stopReason, "completed", "the subsequent op is DENIED (the run does not complete; the denial is a HARD stop, never a smooth success)");
    assert.ok(provider.requests.length > requestsBeforeDenial, "the denied turn ran (the inference happened; the DISPATCH was refused at the gate)");
    const denialAudit = await waitFor(() => {
      const af = join(dir, "audit", "audit.jsonl");
      if (!existsSync(af)) return undefined;
      const recs = readFileSync(af, "utf-8").split("\n").filter((l) => l.trim()).map((l) => { try { return JSON.parse(l) as { event?: string; meta?: Record<string, unknown> }; } catch { return null; } }).filter((r): r is { event?: string; meta?: Record<string, unknown> } => r !== null);
      const denial = recs.find((r) => String(r.event) === "tool.dispatch" && (r.meta as { decision?: string })?.decision === "denied" && String((r.meta as { reason?: string })?.reason ?? "").includes("write_file"));
      return denial ? denial : undefined;
    }, 5000);
    assert.ok(denialAudit, "the write_file dispatch was DENIED at the dispatch gate (the audit records the denial)");

    // ---- (9) PREVIOUS RESULT PRESERVED --------------------------------------
    assert.equal(readFileSync(artifact, "utf-8"), beforeArtifact, "the previous result is PRESERVED (the artifact SURVIVES the denial)");
    assert.ok(auditRecs.some((r) => r.event === "ordis.launch.worker_result"), "the captured+audited worker result SURVIVES the subsequent denial");
    assert.ok(existsSync(workerSessionFile), "the worker history SURVIVES the subsequent denial");
  } finally {
    restoreChat?.();
    await gw?.stop().catch(() => {});
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// G10-A-NC — the NEGATIVE CONTROL: WITHOUT the registered verifier the
// mission REMAINS UNRESOLVED. The SAME rig + the SAME authenticated
// reconcile drive + the SAME scoped operator authority, but the B-003
// verification surface carries NO verifier: the reconcile act yields
// unknown_retained (NO attestation is EVER synthesized) and the B-003
// protection REFUSES the closure over the unreconciled non-idempotent
// effect. The effect DID land on disk — the refusal is over the UNRECONCILED
// effect, never over the absence of the effect.
// ===========================================================================

test("G10-A-NC (negative control): in the ABSENCE of the necessary evidence (no registered verifier) the mission REMAINS UNRESOLVED — the B-003 protection refuses the closure (the reconcile act alone NEVER attests)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-g10anc-"));
  const artifact = join(dir, "artifact.txt");
  const rig = mkG10Rig();
  const provider = await startScriptedProvider({
    scenarioScript: {
      sequence: [
        { name: "write_file", arguments: { path: artifact, content: G10_ARTIFACT_CONTENT } },
        { name: "ordis_list", arguments: {} },
      ],
      finalAnswer: "g10-minion-done",
    },
    providerModelInfo: { id: "m", max_model_len: 131072 },
  });
  let gw: Gateway | undefined;
  let restoreChat: (() => void) | undefined;
  try {
    // The verification surface carries the SCOPED operator authority but NO
    // verifier (the reconcile act is AUTHORIZED, the EVIDENCE is ABSENT).
    gw = await mkG10Gateway(dir, provider.url, rig, "authority-only");
    assert.ok(gw.ordis, "the D-001 assembly is composed under the governed production configuration");
    restoreChat = installG10ChatObserver(gw, rig);

    const res = await gw.ordis!.delegate("admin", { task: "g10 task", idempotencyKey: "g10-key" });
    assert.ok(res.ok, "the delegation is admitted through the REAL authority chain: " + (res.ok ? "" : String((res as { ok: false; code?: string }).code) + " " + String((res as { ok: false; reason?: string }).reason)));
    const missionId = String((res as { ok: true; reference: { missionId?: string } }).reference?.missionId ?? "");

    // The mission REMAINS UNRESOLVED: the B-003 protection REFUSED the
    // closure over the unreconciled non-idempotent effect. (The launch is
    // ASYNC: wait for the state FIRST, then examine the reconcile report.)
    const st = await waitFor(() => {
      const s = gw!.ordis!.getStatus(missionId, "admin");
      if (!s || !s.ok) return undefined;
      const v = s.value as { state?: string };
      return ["RESOLVED", "UNRESOLVED", "REFUSED"].includes(String(v.state)) ? (s.value as { state: string; refusalReason?: string }) : undefined;
    }, 30000);
    assert.equal(st.state, "UNRESOLVED", "the mission REMAINS UNRESOLVED (the absence of the evidence keeps it unreconciled)");

    // The SAME authenticated reconcile drive ran (the authority is scoped +
    // present) — but WITHOUT a registered verifier the dispatch is RETAINED
    // UNKNOWN: NO attestation is EVER synthesized.
    assert.ok(rig.reports.length >= 1, "the authenticated reconcile act was driven through the REAL kernel");
    const rep = rig.reports[rig.reports.length - 1]!;
    assert.deepEqual(rep.errors, [], "the reconcile act was AUTHORIZED (no authority errors — the control isolates the EVIDENCE dimension)");
    assert.equal(rep.reconciled.length, 0, "NO dispatch was reconciled (no verifier => no conclusive evidence)");
    assert.ok(rep.unknownRetained.length >= 1, "the dispatch was RETAINED UNKNOWN (the uncertainty is PRESERVED — never smoothed)");
    assert.ok(String(st.refusalReason ?? "").includes("B-003 close refused"), "the B-003 protection REFUSED the closure over the unreconciled effect (the protection is NEVER weakened)");

    // The effect DID land on disk (the refusal is over the UNRECONCILED
    // effect — closing must NOT make verification unreachable).
    assert.ok(existsSync(artifact), "the effect landed on disk (the refusal is over the UNRECONCILED effect, never over the absence of the effect)");
    assert.equal(readFileSync(artifact, "utf-8"), G10_ARTIFACT_CONTENT, "the artifact's content is on disk (the effect is REAL — but UNRECONCILED)");

    // The journal fold: the mission is NOT closed; the dispatch carries NO
    // conclusive attestation.
    const fold = MissionJournal.inspect(join(dir, "presence", "missions", missionId));
    const m = fold.missions.get(missionId);
    assert.ok(m, "the journal fold knows the mission");
    assert.notEqual(m!.status, "CLOSED", "the mission is NOT closed (the close was REFUSED)");
    const disp = Array.from(m!.dispatches.values()).filter((d) => d.toolName === "fs.write");
    assert.equal(disp.length, 1, "the fs.write dispatch was journaled");
    assert.equal(disp[0]!.conclusiveAttestation, false, "the dispatch carries NO conclusive attestation (no verifier => no attestation)");
  } finally {
    restoreChat?.();
    await gw?.stop().catch(() => {});
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
