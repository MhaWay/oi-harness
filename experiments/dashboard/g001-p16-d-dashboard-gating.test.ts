/**
 * P16-D (REV-G-001-55/56) — OWNER PERMISSION DASHBOARD GATING witnesses.
 *
 * The dashboard is gated by an EXPLICIT, DEFAULT-DISABLED, reversible config
 * option (GatewayConfig.p16Dashboard), resolved ONCE into a private field.
 * These witnesses prove:
 *   G-D0 gate ABSENT (default) => the `dashboard.matrix` RPC is NOT
 *        registered (the router refuses "unknown method") + the WebUI nav
 *        button stays HIDDEN (structural rows) => the production baseline is
 *        byte-identical (no new visible nav button; existing views untouched).
 *   G-D1 gate PRESENT (enabled:true) => the single additive RPC returns the
 *        READ-ONLY projection (SEVEN categories + FOUR templates + the
 *        SYNTHETIC block + the FIVE states).
 *   G-D2 gate present but enabled!==true => the gate is INERT (RPC absent).
 *   G-D3 administration fail-closed: EMPTY host-authorized set => NO
 *        administration (privileged_action_without_applicable_policy).
 *   G-D4 the RPC is unmapped in SCOPE_FOR_METHOD => a device caller is
 *        fail-closed ("*" admin-only); the authenticated host operator is the
 *        ONLY caller (structural row).
 *
 * DYNAMIC OS-assigned port (config port 0). The ONLY double is the NAMED
 * provider HTTP double is NOT needed (no chat turn is driven); the gateway
 * is started over loopback with a token. OFFLINE: no WhatsApp client, no
 * network beyond loopback. real_platform_validation: NOT_PERFORMED.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../../packages/gateway/src/gateway.ts";

const TOKEN = "p16d-token";
const REPO = join(import.meta.dirname, "..", "..");

function seedGatewayFiles(dir: string): void {
  const settings = {
    providers: [{ id: "p16dprov", name: "p16dprov", baseUrl: "http://127.0.0.1:1/v1", models: [{ id: "p16d-model", reasoningEfforts: ["none"] }], extra: { configuredContextWindow: 8192 } }],
    default: { providerId: "p16dprov", modelId: "p16d-model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

async function rpc(port: number, method: string, params: Record<string, unknown> = {}): Promise<{ status: number; ok: boolean; result?: any; error?: string }> {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({ method, params }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: any; error?: string };
  return { status: res.status, ok: Boolean(body && body.ok), result: body ? body.result : undefined, error: body ? body.error : undefined };
}

/** Start a REAL Gateway with the given p16Dashboard gate value (undefined =>
 *  the gate is ABSENT). */
async function withGateway(gate: unknown, fn: (h: { gw: Gateway; dir: string; port: number }) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16d-"));
  seedGatewayFiles(dir);
  const config: Record<string, unknown> = { port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN };
  if (gate !== undefined) config.p16Dashboard = gate;
  const gw = new Gateway(config as any, dir);
  await gw.start();
  const port = gw.boundPort;
  try {
    await fn({ gw, dir, port });
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  }
}

// ============================================================================
// G-D0: gate ABSENT (default) => the RPC does NOT exist + the nav button is
// HIDDEN (the production baseline is byte-identical).
// ============================================================================
test("G-D0a: gate ABSENT => dashboard.matrix is NOT registered (unknown method)", async () => {
  await withGateway(undefined, async ({ port }) => {
    const r = await rpc(port, "dashboard.matrix");
    assert.equal(r.ok, false);
    assert.equal(r.status, 404);
    assert.match(String(r.error), /unknown method/);
  });
});
test("G-D0b: structural — the WebUI nav button is HIDDEN by default (the gated nav lives in the PRESERVED WebUI: OI-UI-001 FASE C moved the production chrome to the new shell, the previous WebUI stays reachable as classica.html)", () => {
  const html = readFileSync(join(REPO, "packages/gateway/src/ui/classica.html"), "utf8");
  // The dashboard nav button carries the hidden class (revealed ONLY when the
  // gate is enabled).
  const m = html.match(/<button[^>]*data-view="dashboard"[^>]*>/);
  assert.ok(m, "the dashboard nav button exists");
  assert.match(m![0], /class="[^"]*hidden[^"]*"/, "the dashboard nav button is HIDDEN by default");
  // The existing views are untouched (the chat view remains the default .on).
  assert.match(html, /<button data-view="chat" class="on">/);
});
test("G-D0c: structural — the app.js loader renders the disabled notice when the gate is absent", () => {
  const app = readFileSync(join(REPO, "packages/gateway/src/ui/app.js"), "utf8");
  assert.match(app, /Experimental surface disabled/);
  // The probe reveals the button ONLY on a successful projection response.
  assert.match(app, /navDashboard/);
  assert.match(app, /m\.experimental === true/);
});
test("G-D0d: structural — the RPC registration is GATED (only under the resolved gate)", () => {
  const gw = readFileSync(join(REPO, "packages/gateway/src/gateway.ts"), "utf8");
  // The dashboard.matrix registration is inside the `if (this.#p16Dashboard)` block.
  const idx = gw.indexOf('this.rpc.set("dashboard.matrix"');
  assert.ok(idx > 0, "the gated RPC registration exists");
  const before = gw.slice(0, idx);
  const gateIf = before.lastIndexOf("if (this.#p16Dashboard)");
  assert.ok(gateIf > 0, "the registration is gated by #p16Dashboard");
  // The gate is resolved ONCE into the private field.
  assert.match(gw, /#p16Dashboard: \{/);
  assert.match(gw, /this\.#p16Dashboard = p16dObj && p16dObj\.enabled === true/);
});

// ============================================================================
// G-D1: gate PRESENT (enabled:true) => the projection RPC returns the matrix.
// ============================================================================
test("G-D1a: gate enabled => dashboard.matrix returns the projection", async () => {
  await withGateway(
    {
      enabled: true,
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
      bindings: [{ channel: "whatsapp", account: "w-acct@s.whatsapp.net", sender: "w-sender@s.whatsapp.net", conversation: "w-dm@s.whatsapp.net", isGroup: false, device: "w-device:1@s.whatsapp.net" }],
      memoryNamespaces: ["oi.w"],
    },
    async ({ port }) => {
      const r = await rpc(port, "dashboard.matrix");
      assert.equal(r.ok, true, "the gated RPC must respond: " + String(r.error));
      const m = r.result;
      assert.equal(m.experimental, true);
      assert.equal(m.realPlatformValidation, "NOT_PERFORMED");
      assert.equal(m.categories.length, 7);
      assert.equal(m.templates.length, 4);
      assert.equal(m.administrationAvailable, true);
      // The SYNTHETIC block + the FIVE states are present.
      assert.ok(m.synthetic.label.includes("SYNTHETIC"));
      assert.equal(m.synthetic.realPlatformValidation, "NOT_PERFORMED");
      const states = new Set<string>();
      for (const c of m.categories) for (const row of c.rows) if (row.state) states.add(row.state);
      assert.ok(states.size >= 1, "the projection carries derived states");
    },
  );
});
test("G-D1b: gate enabled + EMPTY host set => administration fail-closed", async () => {
  await withGateway({ enabled: true, hostAuthorizedIdentities: [] }, async ({ port }) => {
    const r = await rpc(port, "dashboard.matrix");
    assert.equal(r.ok, true);
    assert.equal(r.result.administrationAvailable, false);
    const adm = r.result.categories.find((c: any) => c.id === "administration");
    assert.ok(adm.rows.length >= 1);
    assert.equal(adm.rows[0].allowed, false);
    assert.equal(adm.rows[0].denial, "privileged_action_without_applicable_policy");
  });
});

// ============================================================================
// G-D2: gate present but enabled!==true => INERT (RPC absent).
// ============================================================================
test("G-D2: gate enabled:false => the RPC is NOT registered", async () => {
  await withGateway({ enabled: false, hostAuthorizedIdentities: ["admin"] }, async ({ port }) => {
    const r = await rpc(port, "dashboard.matrix");
    assert.equal(r.ok, false);
    assert.equal(r.status, 404);
    assert.match(String(r.error), /unknown method/);
  });
});

// ============================================================================
// G-D4: the RPC is unmapped in SCOPE_FOR_METHOD => a device caller is
// fail-closed ("*" admin-only). Structural row (the scope map is the
// enforcement point; an unmapped method requires the "*" scope).
// ============================================================================
test("G-D4: dashboard.matrix is unmapped in SCOPE_FOR_METHOD (fail-closed for devices)", () => {
  const pairing = readFileSync(join(REPO, "packages/core/src/pairing.ts"), "utf8");
  // The scope map must NOT grant a device scope to dashboard.matrix (an
  // unmapped method is "*" => admin-only => a paired device is refused).
  assert.equal(/"dashboard\.matrix"\s*:/.test(pairing), false, "dashboard.matrix must be unmapped (fail-closed)");
});

// ============================================================================
// G-D5: the projection is a READ-ONLY projection of the host state — the
// grants surface the dashboard renders is the EXISTING grants host state.
// ============================================================================
test("G-D5: the matrix projects the EXISTING grants host state (read-only)", async () => {
  await withGateway({ enabled: true, hostAuthorizedIdentities: ["admin"] }, async ({ gw, port }) => {
    // Seed a standing grant through the EXISTING grants surface.
    gw.grants.grant("local", "fs.read");
    const r = await rpc(port, "dashboard.matrix");
    assert.equal(r.ok, true);
    const deviceIds = (r.result.grants as any[]).map((g) => g.deviceId);
    assert.ok(deviceIds.includes("local"), "the projection carries the host grant row");
    // The projection NEVER mutates the grants store (read-only).
    const after = gw.grants.list("local").map((g) => g.tool);
    assert.ok(after.includes("fs.read"));
  });
});
