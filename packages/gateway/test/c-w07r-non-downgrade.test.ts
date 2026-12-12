// C-W07-R (REV-C-001-06 residual — PERSISTED_POLICY_AND_OWNER_ISOLATION):
// the MANDATORY non-downgrade witness (SAME dataDir):
//   opt-in ON -> create job + watch -> stop -> restart with opt-in OFF ->
//   ZERO legacy callbacks fire for the previously governed entities.
// The two conditions are NOT equivalent: a NEW install with opt-in OFF
// keeps the legacy baseline (bit-identical to b21c19d).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";

const tmps: string[] = [];
const tmp = (tag: string) => { const d = mkdtempSync(join(tmpdir(), "oi-cw07r-" + tag + "-")); tmps.push(d); return d; };
after(async () => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function rpcClient(gw: Gateway, port: number) {
  return (method: string, params: unknown): Promise<any> =>
    new Promise((resolve, reject) => {
      const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + gw.config.token);
      const id = "t" + Math.random();
      const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } reject(new Error("rpc timeout " + method)); }, 10_000);
      s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
      s.on("message", (raw: Buffer) => {
        const m = JSON.parse(String(raw)) as { type?: string; id?: string; error?: string; result?: unknown };
        if (m.type === "rpc:res" && m.id === id) {
          clearTimeout(timer);
          try { s.close(); } catch { /* noop */ }
          if (m.error) reject(new Error(m.error)); else resolve(m.result);
        }
      });
      s.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
    });
}

async function waitFor(pred: () => boolean, timeoutMs = 5_000, stepMs = 25): Promise<boolean> {
  const t0 = Date.now();
  for (;;) {
    if (pred()) return true;
    if (Date.now() - t0 >= timeoutMs) return pred();
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

// The LEGACY callback seam: ChatRuntime.chat() — the direct chat form the
// governed pipeline must NEVER fall back to (B3-6). The spy REPLACES the
// real method: a recorded call IS a legacy callback fire.
function spyLegacyChat(gw: Gateway): Array<{ sessionId: string; message: string }> {
  const calls: Array<{ sessionId: string; message: string }> = [];
  gw.chat.chat = (async (...args: unknown[]) => {
    calls.push({ sessionId: String(args[0] ?? ""), message: String(args[1] ?? "") });
    return { text: "legacy-spy" };
  }) as typeof gw.chat.chat;
  return calls;
}

// ----------------------------------------------------------------------------
// THE non-downgrade witness (SAME dataDir): ON -> job + watch -> stop ->
// OFF restart -> ZERO legacy callbacks for the previously governed entities.
// ----------------------------------------------------------------------------
test("C-W07-R non-downgrade: SAME dataDir — ON creates job+watch -> restart OFF -> ZERO legacy callbacks for the governed entities", async (t) => {
  const dir = tmp("same-dir");
  const portOn = 19671;
  const portOff = 19672;

  // == PHASE 1 — opt-in ON: create the job + the watch through the RPC
  // ingress; both identities are recorded in the PERSISTED policy store.
  const gwOn = new Gateway({ port: portOn, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", presenceGoverned: true }, dir);
  assert.ok(gwOn.presence, "opt-ON: the presence plane is constructed");
  await gwOn.start();
  const callOn = rpcClient(gwOn, portOn);
  const at = new Date(Date.now() + 10 * 60_000).toISOString();
  const job = await callOn("schedule.create", { label: "cw07r-job", message: "cw07r-governed-message", sessionId: "main", cadence: { type: "once", at } });
  assert.ok(job && job.id, "the job was created under the opt-in");
  const watch = await callOn("initiative.create", { dotSessionId: "main", label: "cw07r-watch", observes: ["manual"], remit: "cw07r" });
  assert.ok(watch && watch.id, "the watch was created under the opt-in");

  // The PERSISTED governed-policy store recorded BOTH identities
  // (TS-7/TS-9; nonDowngrade is ALWAYS true in a governed-routing-policy-v1).
  const policyFile = join(dir, "presence", "routing", "presence-governed-policies.json");
  assert.ok(existsSync(policyFile), "the persisted governed-policy store exists");
  const policies = (JSON.parse(readFileSync(policyFile, "utf8")) as { policies: Array<{ jobId?: string; watchId?: string; governed: boolean; nonDowngrade: boolean }> }).policies;
  assert.ok(policies.some((p) => p.jobId === job.id && p.governed === true && p.nonDowngrade === true), "the JOB identity is persisted GOVERNED");
  assert.ok(policies.some((p) => p.watchId === watch.id && p.governed === true && p.nonDowngrade === true), "the WATCH identity is persisted GOVERNED");
  await gwOn.stop();

  // == PHASE 2 — the SAME dataDir, opt-in OFF: restart. The routing
  // consults the PERSISTED policy; the legacy callbacks must NEVER fire
  // for the previously governed entities (no downgrade; fail closed).
  const gwOff = new Gateway({ port: portOff, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off" }, dir);
  assert.equal(gwOff.presence, null, "opt-OFF: NO presence plane is constructed");
  const legacyCalls = spyLegacyChat(gwOff);
  await gwOff.start();
  const callOff = rpcClient(gwOff, portOff);

  // Attempt BOTH governed fires: the job (run-now) and the watch (emit).
  const runRes = await callOff("schedule.runNow", { id: job.id });
  assert.equal(runRes.ok, true, "run-now is attempted (the fire callback must refuse)");
  await callOff("initiative.emit", { kind: "manual", text: "cw07r manual signal" });

  // The job fire settles through the REFUSED callback (the fail-closed
  // refusal is recorded on the job — no legacy chat callback ran).
  const settled = await waitFor(() => {
    const j = gwOff.scheduler.get(job.id);
    return !!j && typeof j.lastResult === "string" && j.lastResult.length > 0;
  }, 5_000);
  assert.ok(settled, "the job fire settled (through the refused callback)");
  const jr = gwOff.scheduler.get(job.id);
  assert.match(String(jr?.lastResult ?? ""), /C-W07-R|governed/i, "the governed job fire FAILS CLOSED (no legacy chat callback)");
  // The governed watch is SUPPRESSED at startup (disabled; fail closed —
  // emit() skips disabled watches, so the legacy fire can never run).
  const w2 = gwOff.initiative.list().find((x) => x.id === watch.id);
  assert.ok(w2, "the watch survived the restart (same dataDir)");
  assert.equal(w2.enabled, false, "the governed watch is SUPPRESSED under opt-OFF (fail closed)");
  // Give any forbidden legacy fire every chance to run.
  await new Promise((r) => setTimeout(r, 500));

  // == ZERO legacy callbacks for the previously governed entities.
  assert.equal(legacyCalls.length, 0, "ZERO legacy callbacks of ANY kind fired for the previously governed entities");
  assert.equal(legacyCalls.filter((c) => c.message.includes("cw07r-governed-message")).length, 0, "the governed job NEVER fired the legacy chat callback");
  assert.equal(legacyCalls.filter((c) => c.message.includes("[initiative:wakeup]")).length, 0, "the governed watch NEVER fired the legacy fire callback");
  await gwOff.stop();
});

// ----------------------------------------------------------------------------
// The baseline counterpart: a NEW install with opt-in OFF keeps the legacy
// behaviour VERBATIM (the two conditions are NOT equivalent).
// ----------------------------------------------------------------------------
test("C-W07-R baseline: a NEW install with opt-in OFF keeps the legacy behaviour (the two conditions are NOT equivalent)", async (t) => {
  const dir = tmp("fresh-off");
  const port = 19673;
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off" }, dir);
  assert.equal(gw.presence, null, "opt-OFF: NO presence plane is constructed");
  const legacyCalls = spyLegacyChat(gw);
  await gw.start();
  const call = rpcClient(gw, port);
  const at = new Date(Date.now() + 10 * 60_000).toISOString();
  const job = await call("schedule.create", { label: "base-job", message: "base-message", sessionId: "main", cadence: { type: "once", at } });
  assert.ok(job && job.id, "the job was created");
  const watch = await call("initiative.create", { dotSessionId: "main", label: "base-watch", observes: ["manual"], remit: "base" });
  assert.ok(watch && watch.id, "the watch was created");

  const runRes = await call("schedule.runNow", { id: job.id });
  assert.equal(runRes.ok, true);
  await call("initiative.emit", { kind: "manual", text: "base manual signal" });

  // The legacy callbacks FIRE (the baseline is preserved verbatim).
  const ok = await waitFor(() => legacyCalls.length >= 2, 5_000);
  assert.ok(ok, "the legacy callbacks FIRE on a fresh opt-OFF install (baseline preserved)");
  assert.ok(legacyCalls.some((c) => c.message.includes("[scheduled: base-job]") && c.message.includes("base-message")), "the legacy job fire carried the job message");
  assert.ok(legacyCalls.some((c) => c.message.includes("[initiative:wakeup]") && c.message.includes("base-watch")), "the legacy watch fire carried the wake message");

  // NO governed policy was recorded for a never-governed install.
  const policyFile = join(dir, "presence", "routing", "presence-governed-policies.json");
  const recorded = existsSync(policyFile)
    ? ((JSON.parse(readFileSync(policyFile, "utf8")) as { policies?: unknown[] }).policies ?? [])
    : [];
  assert.equal(recorded.length, 0, "a fresh opt-OFF install records NO governed policy (legacy baseline)");
  await gw.stop();
});