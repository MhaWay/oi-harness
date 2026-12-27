// g001-wc16-crash-recovery — WC16 witness: INTERRUPTION + RESTITUTION on the
// installed path (acceptance table, Recovery row). A CRASH (SIGKILL — no
// governed stop) leaves the restore lock; the next start is REFUSED with
// actionable guidance; the explicit recovery command quarantines the stale
// lock; the gateway then starts again and stops gracefully.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const BIN = join(REPO, "packages", "cli", "src", "bin.ts");

interface Spawned {
  child: ChildProcess;
  exited: Promise<{ code: number | null; signal: string | null }>;
  out: { text: string };
}

function spawnGateway(home: string, port: number): Spawned {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", BIN, "gateway", "start", "--host", "127.0.0.1", "--port", String(port)],
    { env: { ...process.env, HOME: home }, stdio: ["ignore", "pipe", "pipe"] },
  );
  const out = { text: "" };
  child.stdout?.on("data", (d) => { out.text += String(d); });
  child.stderr?.on("data", (d) => { out.text += String(d); });
  const exited = new Promise<{ code: number | null; signal: string | null }>((res) => {
    child.on("exit", (code, signal) => res({ code, signal }));
  });
  return { child, exited, out };
}

function runCli(home: string, args: string[]): Promise<{ code: number | null; output: string }> {
  return new Promise((res) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", BIN, ...args], {
      env: { ...process.env, HOME: home }, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout?.on("data", (d) => { output += String(d); });
    child.stderr?.on("data", (d) => { output += String(d); });
    child.on("exit", (code) => res({ code, output }));
  });
}

async function waitHealth(port: number, timeoutMs = 25000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  return false;
}

describe("WC16 crash recovery", () => {
  it("crash -> refusal with guidance -> explicit recovery -> restart -> graceful stop", async () => {
    const home = mkdtempSync(join(tmpdir(), "oh-wc16-rec-"));
    const envPort = Number(process.env.OI_TEST_PORT);
    const port = Number.isFinite(envPort) && envPort > 1024 ? envPort : 20000 + Math.floor(Math.random() * 40000);
    // 1) healthy start, then CRASH (SIGKILL — no governed stop).
    const a = spawnGateway(home, port);
    assert.ok(await waitHealth(port), "first start healthy; output: " + a.out.text);
    a.child.kill("SIGKILL");
    await a.exited;
    const lockPath = join(home, ".o-harness", "restore.lock");
    assert.ok(existsSync(lockPath), "crash leaves the restore lock");
    // 2) next start is REFUSED with actionable guidance (the exact command).
    const refused = await runCli(home, ["gateway", "start", "--host", "127.0.0.1", "--port", String(port)]);
    assert.equal(refused.code, 1, "start refused (exit 1)");
    assert.ok(refused.output.includes("restore.lock"), "refusal mentions restore.lock");
    assert.ok(refused.output.includes("instances recover"), "refusal gives the exact recovery command");
    // 3) explicit recovery quarantines the stale lock (fail-closed inside).
    const rec = await runCli(home, ["instances", "recover"]);
    assert.equal(rec.code, 0, "recovery succeeds (exit 0); output: " + rec.output);
    assert.ok(!existsSync(lockPath), "lock quarantined away");
    // 4) restart works; graceful stop releases everything again.
    const b = spawnGateway(home, port);
    assert.ok(await waitHealth(port), "restart after recovery; output: " + b.out.text);
    b.child.kill("SIGTERM");
    const rb = await b.exited;
    assert.equal(rb.code, 0, "graceful stop after recovery");
  }, 180000);
});
