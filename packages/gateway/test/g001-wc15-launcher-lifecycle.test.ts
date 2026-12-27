// g001-wc15-launcher-lifecycle — WC15 witness: ORDERLY SHUTDOWN +
// PERSISTENCE ACROSS RESTART (REV-G-001-88 requirements 2+4). Spawns the
// real CLI entry (the packaged runtime path), stops it with SIGTERM (the
// governed stop must release port/dataDir/restore.lock/journal), then
// restarts with the SAME data dir AND the SAME port: the start must NOT be
// refused (proving the resources were released) and the config/token must
// be preserved.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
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

describe("WC15 launcher lifecycle", () => {
  it("SIGTERM performs a governed stop; restart with the same data dir and port preserves config", async () => {
    const home = mkdtempSync(join(tmpdir(), "oh-wc15-life-"));
    const envPort = Number(process.env.OI_TEST_PORT);
    const port = Number.isFinite(envPort) && envPort > 1024 ? envPort : 20000 + Math.floor(Math.random() * 40000);
    // First run: config + token are generated; the lock is held while running.
    const a = spawnGateway(home, port);
    assert.ok(await waitHealth(port), "gateway must become healthy; output: " + a.out.text);
    const cfgPath = join(home, ".o-harness", "config.json");
    assert.ok(existsSync(cfgPath), "config.json created on first run");
    const token1 = (JSON.parse(readFileSync(cfgPath, "utf-8")) as { token: string }).token;
    assert.ok(existsSync(join(home, ".o-harness", "restore.lock")), "lock held while running");
    // SIGTERM -> governed stop -> clean exit code 0.
    a.child.kill("SIGTERM");
    const ra = await a.exited;
    assert.equal(ra.code, 0, "graceful exit code 0 (got " + JSON.stringify(ra) + "; output: " + a.out.text + ")");
    assert.ok(!existsSync(join(home, ".o-harness", "restore.lock")), "restore.lock released by the governed stop");
    // Restart with the SAME data dir AND the SAME port: proves port/dataDir
    // were released and the start is NOT refused; token must be preserved.
    const b = spawnGateway(home, port);
    assert.ok(await waitHealth(port), "restart must succeed (no lock/port refusal); output: " + b.out.text);
    const token2 = (JSON.parse(readFileSync(cfgPath, "utf-8")) as { token: string }).token;
    assert.equal(token2, token1, "config/token preserved across restart");
    b.child.kill("SIGTERM");
    const rb = await b.exited;
    assert.equal(rb.code, 0, "second graceful stop");
  }, 180000);
});
