// g001-bc02-lost-config-restart — ALPHA-BC02 residual (REV-G-001-93 §3,
// REV-G-001-95 §2) end-to-end witness through the REAL Gateway and the REAL
// RPC surface, over the EXACT sequence the reviewer asked for:
//   1. clean install
//   2. authorization through the REAL administrative path (wizard.preview +
//      wizard.apply — the consumed-state sink buildWorkspaceSink writes
//      Settings.workspaceDir into the document SettingsStore ACTUALLY consumes)
//   3. verify the document really consumed by SettingsStore (settings.json via
//      settingsFilePath() semantics — dataDir/settings.json, NEVER config.json)
//   4. positive check inside the perimeter
//   5. negative check outside the perimeter
//   6. loss of the CORRECT document (settings.json; the durable governed
//      wizard history stays intact)
//   7. re-evaluation while the process is still active
//   8. stop and reconstruction of the Gateway
//   9. new positive and negative checks
//   10. separate verification of an explicit, legitimate revocation (a folded
//       history whose LAST set_working_directory op removed the folder yields
//       the baseline — a legitimately removed authorization is NEVER restored)
// The loss of a previously restrictive configuration must never widen the
// authority: the durable governed history keeps the restrictive scope in
// effect across the restart (fail-closed, no second authorization system).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";

const TEST_TOKEN = "wc-bc02-restart-token-0123456789";

function allocPort(): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const srv = createServer();
    srv.once("error", rejectPromise);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => (port > 0 ? resolvePromise(port) : rejectPromise(new Error("no loopback port allocated"))));
    });
  });
}

function rpc(port: number, method: string, params: unknown): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + encodeURIComponent(TEST_TOKEN));
    const id = "bcr-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("rpc timeout " + method)); }, 20000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: unknown };
      if (m.type !== "rpc:res" || m.id !== id) return;
      clearTimeout(timer);
      try { s.close(); } catch { /* noop */ }
      resolvePromise(m.error ? { ok: false, error: String((m.error as { message?: string })?.message ?? m.error) } : { ok: true, result: m.result });
    });
    s.on("error", (e) => { clearTimeout(timer); rejectPromise(e); });
  });
}

test("BC02-R01 lost configuration across a REAL restart never widens authority", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02r-"));
  const work = join(dir, "work");
  mkdirSync(work, { recursive: true });
  // The document SettingsStore ACTUALLY consumes (models.ts: join(dir,"settings.json")).
  const settingsPath = join(dir, "settings.json");
  const wizardPath = join(dir, "wizard", "config.json");
  const outside = join(tmpdir(), "bc02r-escape.md");
  rmSync(outside, { force: true });

  let gw1: Gateway | null = null;
  let gw2: Gateway | null = null;
  let gw3: Gateway | null = null;
    let gw4: Gateway | null = null;
  try {
    // 1. CLEAN INSTALL: no settings, no wizard history => absent scope.
    const p1 = await allocPort();
    gw1 = new Gateway({ port: p1, host: "127.0.0.1", plugins: ["@o-harness/plugin-local"], tls: "off", overlay: "off", token: TEST_TOKEN }, dir);
    await gw1.start();

    // 2. AUTHORIZATION through the REAL administrative path (preview + apply).
    const proposal = { ops: [{ kind: "set_working_directory", target: work }] };
    const preview = await rpc(p1, "wizard.preview", { proposal });
    assert.equal(preview.ok, true, "wizard.preview accepted");
    const previewToken = (preview.result as { preview?: unknown })?.preview;
    assert.ok(previewToken, "preview token present");
    const applied = await rpc(p1, "wizard.apply", { proposal, preview: previewToken });
    assert.equal(applied.ok, true, "wizard.apply (real administrative path) accepted: " + JSON.stringify(applied.error ?? applied.result));

    // 3. VERIFY the document really consumed by SettingsStore.
    assert.ok(existsSync(settingsPath), "the consumed document settings.json exists (NEVER config.json)");
    const consumed = JSON.parse(readFileSync(settingsPath, "utf-8")) as { workspaceDir?: string };
    assert.equal(consumed.workspaceDir, resolve(work), "Settings.workspaceDir persisted in the CONSUMED document");
    assert.ok(existsSync(wizardPath), "the durable governed history exists alongside");

    // 4. POSITIVE check inside the perimeter.
    const inside1 = await rpc(p1, "device.fs.write", { path: join(work, "nota-1.md"), content: "ciao" });
    assert.equal(inside1.ok, true, "in-scope write allowed");
    assert.equal(readFileSync(join(work, "nota-1.md"), "utf-8"), "ciao");

    // 5. NEGATIVE check outside the perimeter.
    const deny1 = await rpc(p1, "device.fs.write", { path: outside, content: "z" });
    assert.equal(deny1.ok, false, "out-of-scope write refused");
    assert.ok(!existsSync(outside), "nothing landed outside the perimeter");

    // 6. LOSS of the CORRECT document (settings.json); history stays intact.
    rmSync(settingsPath);

    // 7. RE-EVALUATION while the process is STILL ACTIVE: the guard re-reads
    //    on every operation => absent settings => durable history recovers the
    //    restrictive scope. No wider authority.
    const denyLive = await rpc(p1, "device.fs.write", { path: outside, content: "z" });
    assert.equal(denyLive.ok, false, "out-of-scope write STILL refused while the process is active after the loss");
    assert.ok(!existsSync(outside), "nothing landed outside after the loss");
    const insideLive = await rpc(p1, "device.fs.write", { path: join(work, "nota-live.md"), content: "vivo" });
    assert.equal(insideLive.ok, true, "in-scope write still allowed after the loss");

    // 8. STOP and RECONSTRUCTION of the Gateway on the same dataDir.
    await gw1.stop();
    gw1 = null;
    const p2 = await allocPort();
    gw2 = new Gateway({ port: p2, host: "127.0.0.1", plugins: ["@o-harness/plugin-local"], tls: "off", overlay: "off", token: TEST_TOKEN }, dir);
    await gw2.start();

    // 9. NEW positive and negative checks after the restart.
    const deny2 = await rpc(p2, "device.fs.write", { path: outside, content: "z" });
    assert.equal(deny2.ok, false, "out-of-scope write STILL refused after the loss + restart");
    assert.ok(!existsSync(outside), "nothing landed outside the perimeter after restart");
    const inside2 = await rpc(p2, "device.fs.write", { path: join(work, "nota-2.md"), content: "dopo" });
    assert.equal(inside2.ok, true, "in-scope write still allowed after restart");
    assert.equal(readFileSync(join(work, "nota-2.md"), "utf-8"), "dopo");
    const render = await rpc(p2, "wizard.render", {});
    assert.equal(render.ok, true, "boot surface intact after the recovery");
    await gw2.stop();
    gw2 = null;

    // 10-13. INDEPENDENT revocation sequence over the REAL administrative
    //     path (REV-G-001-97 §4): real grant -> authorized write succeeds ->
    //     real revocation -> write in the SAME folder refused -> restart ->
    //     refusal confirmed -> new explicit grant -> positive control.
    //     No manual seeding: every transition is reached the way the user
    //     reaches it (wizard.preview + wizard.apply).
    const p3 = await allocPort();
    gw3 = new Gateway({ port: p3, host: "127.0.0.1", plugins: ["@o-harness/plugin-local"], tls: "off", overlay: "off", token: TEST_TOKEN }, dir);
    await gw3.start();
    const grantProposal = { ops: [{ kind: "set_working_directory", target: work }] };
    const grantPreview = await rpc(p3, "wizard.preview", { proposal: grantProposal });
    assert.equal(grantPreview.ok, true, "grant preview accepted");
    const grantApplied = await rpc(p3, "wizard.apply", { proposal: grantProposal, preview: (grantPreview.result as { preview?: unknown })?.preview });
    assert.equal(grantApplied.ok, true, "real administrative grant applied");
    const grantedWrite = await rpc(p3, "device.fs.write", { path: join(work, "nota-grant.md"), content: "dopo concessione" });
    assert.equal(grantedWrite.ok, true, "authorized write inside the granted perimeter succeeds");
    // Real administrative REVOCATION (empty target).
    const revokeProposal = { ops: [{ kind: "set_working_directory", target: "" }] };
    const revokePreview = await rpc(p3, "wizard.preview", { proposal: revokeProposal });
    assert.equal(revokePreview.ok, true, "revocation preview accepted");
    const revokeApplied = await rpc(p3, "wizard.apply", { proposal: revokeProposal, preview: (revokePreview.result as { preview?: unknown })?.preview });
    assert.equal(revokeApplied.ok, true, "real administrative revocation applied");
    const revokedWrite = await rpc(p3, "device.fs.write", { path: join(work, "nota-3.md"), content: "dopo revoca" });
    assert.equal(revokedWrite.ok, false, "after the real-path revocation the write in the SAME folder fails closed");
    assert.match(String((revokedWrite as { error?: string }).error ?? ""), /revocata/);
    assert.ok(!existsSync(join(work, "nota-3.md")), "nothing lands after the revocation");
    // Restart: the revocation PERSISTS (no implicit re-enablement).
    await gw3.stop();
    const p4 = await allocPort();
    gw4 = new Gateway({ port: p4, host: "127.0.0.1", plugins: ["@o-harness/plugin-local"], tls: "off", overlay: "off", token: TEST_TOKEN }, dir);
    await gw4.start();
    const revokedWrite2 = await rpc(p4, "device.fs.write", { path: join(work, "nota-4.md"), content: "dopo riavvio" });
    assert.equal(revokedWrite2.ok, false, "revocation confirmed after restart (fail-closed, never implicit)");
    assert.match(String((revokedWrite2 as { error?: string }).error ?? ""), /revocata/);
    // New explicit grant: positive control.
    const regantPreview = await rpc(p4, "wizard.preview", { proposal: grantProposal });
    const regantApplied = await rpc(p4, "wizard.apply", { proposal: grantProposal, preview: (regantPreview.result as { preview?: unknown })?.preview });
    assert.equal(regantApplied.ok, true, "new explicit grant applied");
    const regantWrite = await rpc(p4, "device.fs.write", { path: join(work, "nota-5.md"), content: "dopo nuova concessione" });
    assert.equal(regantWrite.ok, true, "positive control: write succeeds after the new explicit grant");

  } finally {
    if (gw1) { try { await gw1.stop(); } catch { /* noop */ } }
    if (gw2) { try { await gw2.stop(); } catch { /* noop */ } }
    if (gw3) { try { await gw3.stop(); } catch { /* noop */ } }
    if (gw4) { try { await gw4.stop(); } catch { /* noop */ } }
    rmSync(dir, { recursive: true, force: true });
  }
});
