/**
 * P16-D2 — GATED DISPLAY-FLOW witnesses on a REAL Gateway (dynamic port).
 *
 * The person-centric redesign is PRESENTATION ONLY and lives BEHIND the
 * EXISTING p16Dashboard gate:
 *  D1 gate PRESENT with a host-maintained `display` map => the additive RPC
 *     response carries the host aliases/profiles (PRESENTATION ONLY — NEVER
 *     an authority surface) + the READ-ONLY host device presence
 *     (id/online/trusted/alias) for the Dispositivi tab; the P16-D shape
 *     (SEVEN categories + FOUR templates + the SYNTHETIC block) is
 *     UNCHANGED.
 *  D2 gate PRESENT WITHOUT `display` => the response carries NO display key
 *     (the UI renders the abbreviated host-verified identifiers).
 *  D3 gate ABSENT (default) => the RPC does NOT exist (the production
 *     baseline is byte-identical).
 *
 * OFFLINE: loopback only; no WhatsApp client. Node
 * --experimental-strip-types: NO enums, NO namespaces.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import {
  REPRESENTATIVE_BINDINGS,
  representativePolicyFor,
  REPRESENTATIVE_DISPLAY_NAMES,
  REPRESENTATIVE_DISPLAY_PROFILES,
  REPRESENTATIVE_GRANTS,
  DEV_ONLINE_TRUSTED,
  DEV_OFFLINE,
} from "./representative-fixtures.ts";

const TOKEN = "p16d2-token";

function seedGatewayFiles(dir: string): void {
  const settings = {
    providers: [{ id: "p16d2prov", name: "p16d2prov", baseUrl: "http://127.0.0.1:1/v1", models: [{ id: "p16d2-model", reasoningEfforts: ["none"] }], extra: { configuredContextWindow: 8192 } }],
    default: { providerId: "p16d2prov", modelId: "p16d2-model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

async function rpc(port: number, method: string): Promise<{ ok: boolean; result?: any; error?: string }> {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({ method, params: {} }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: any; error?: string };
  return { ok: Boolean(body && body.ok), result: body ? body.result : undefined, error: body ? body.error : undefined };
}

async function withGateway(gate: unknown, fn: (h: { gw: Gateway; dir: string; port: number }) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16d2-"));
  seedGatewayFiles(dir);
  const config: Record<string, unknown> = { port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN };
  if (gate !== undefined) config.p16Dashboard = gate;
  const gw = new Gateway(config as any, dir);
  await gw.start();
  try {
    await fn({ gw, dir, port: gw.boundPort });
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  }
}

const GATE = {
  enabled: true,
  hostAuthorizedIdentities: ["admin"],
  administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
  bindings: REPRESENTATIVE_BINDINGS,
  policyFor: representativePolicyFor,
  memoryNamespaces: ["oi.rep"],
};

test("D1: gate + display map => the additive response carries the host display labels + host device presence", async () => {
  await withGateway({ ...GATE, display: { names: REPRESENTATIVE_DISPLAY_NAMES, profiles: REPRESENTATIVE_DISPLAY_PROFILES } }, async ({ gw, port }) => {
    // Seed the EXISTING host surfaces (the SAME registry/profiles/grants the
    // state context projects — NO new store).
    const now = Date.now();
    gw.registry.register({ id: DEV_ONLINE_TRUSTED, name: "laptop", kind: "remote", status: "connected", capabilities: [], connectedAt: now, lastSeen: now });
    gw.registry.register({ id: DEV_OFFLINE, name: "tablet", kind: "remote", status: "offline", capabilities: [], connectedAt: now, lastSeen: now });
    gw.profiles.save(DEV_ONLINE_TRUSTED, { trusted: true, alias: "Laptop studio" });
    gw.profiles.save(DEV_OFFLINE, { trusted: false });
    for (const g of REPRESENTATIVE_GRANTS) gw.grants.grant(g.deviceId, g.tool);
    const r = await rpc(port, "dashboard.matrix");
    assert.equal(r.ok, true, "the gated RPC must respond: " + String(r.error));
    const m = r.result;
    // The P16-D shape is UNCHANGED.
    assert.equal(m.experimental, true);
    assert.equal(m.realPlatformValidation, "NOT_PERFORMED");
    assert.equal(m.categories.length, 7);
    assert.equal(m.templates.length, 4);
    assert.ok(m.synthetic.label.includes("SYNTHETIC"));
    // The ADDITIVE presentation metadata.
    assert.ok(m.display, "the gate display map rides the response");
    assert.equal(m.display.names["synthetic-rep-owner-account@s.whatsapp.net"], "Sofia");
    assert.equal(m.display.profiles["synthetic-rep-owner-account@s.whatsapp.net"], "Proprietario");
    assert.ok(Array.isArray(m.hostDevices), "the host device presence is projected read-only");
    const on = m.hostDevices.find((d: any) => d.id === DEV_ONLINE_TRUSTED);
    const off = m.hostDevices.find((d: any) => d.id === DEV_OFFLINE);
    assert.ok(on && on.online === true && on.trusted === true && on.alias === "Laptop studio");
    assert.ok(off && off.online === false && off.trusted === false);
    // The grants surface is the EXISTING host state (read-only).
    const toolDeviceIds = (m.grants as any[]).map((g) => g.deviceId);
    assert.ok(toolDeviceIds.includes(DEV_ONLINE_TRUSTED));
  });
});

test("D2: gate WITHOUT display => the response carries NO display key (abbreviated identifiers are the fallback)", async () => {
  await withGateway(GATE, async ({ port }) => {
    const r = await rpc(port, "dashboard.matrix");
    assert.equal(r.ok, true);
    assert.equal(r.result.display, undefined, "an ABSENT display map projects NO display key");
    assert.ok(Array.isArray(r.result.hostDevices));
  });
});

test("D3: gate ABSENT (default) => the RPC does NOT exist (baseline byte-identical)", async () => {
  await withGateway(undefined, async ({ port }) => {
    const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
      method: "POST",
      headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + TOKEN },
      body: JSON.stringify({ method: "dashboard.matrix", params: {} }),
    });
    assert.equal(res.status, 404);
  });
});
