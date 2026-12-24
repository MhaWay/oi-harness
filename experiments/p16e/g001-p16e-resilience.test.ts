/**
 * G001-P16-E PHASE 3 — RESILIENCE WITNESSES (W11, W12).
 *
 * W11 — a disconnect during an UNCERTAIN-EFFECT mutation: the runtime
 *       performs NO blind re-execution; the B-003 reconciliation entry is
 *       ACTUALLY INVOKED; the block SURVIVES a restart through the durable
 *       persistence (the total dispatch count for the operation stays 1).
 *       The effect counter = the number of times the controlled
 *       callTool dispatch seam was ACTUALLY invoked.
 * W12 — disabling the P16 integration: the seam ABSENT => the baseline is
 *       restored BYTE-IDENTICALLY (no scoped records; the dashboard RPC is
 *       NOT registered; the delegation baseline carries NO governed-memory
 *       scope). Every absence is backed by a PRESENCE control.
 *
 * OFFLINE: loopback only; synthetic identities; the controlled provider
 * double + the controlled callTool seam are the ONLY doubles.
 *   real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, MemoryStore, GrantsStore } from "../../packages/core/src/index.ts";
import { ChatRuntime } from "../../packages/gateway/src/chat.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { deriveConversationScopeKey, OrdisIntegration } from "../../packages/gateway/src/ordis-integration.ts";
import { PresenceGateway } from "../../packages/gateway/src/presence-gateway.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import type { ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import {
  TOKEN, BIND_OWNER, ACCOUNTING,
  controlledGatewayProvider, seedGatewayFiles, rpc,
} from "./p16e-fixtures.ts";

// ===========================================================================
// W11 — DISCONNECT DURING AN UNCERTAIN-EFFECT MUTATION => NO blind
// re-execution; B-003 reconciliation; the block survives a restart.
// ===========================================================================

const EMAIL_TOOL = "scenario:send_email";
const EMAIL_ARGS = { to: "team@example.org", subject: "Q3 report", body: "quarterly summary" };

type W11Rig = {
  dir: string;
  dispatchCount: number;
  dispatchLog: Array<{ deviceId: string; tool: string }>;
  runtime: (recovery: Record<string, unknown> | undefined) => ChatRuntime;
  close: () => void;
};

async function w11Rig(prefix: string): Promise<W11Rig> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16e-w11-" + prefix + "-"));
  const sessions = new SessionsStore(dir);
  sessions.create("P16-E W11 session", "main");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  grants.grant("local", "memory_search");
  const settings = new SettingsStore(dir);
  // The provider emits the SAME email tool call on EVERY request carrying
  // the replay instruction (regardless of the tool-result history): the
  // replay witness must re-emit across separate chat() invocations.
  const provider = await controlledGatewayProvider((body) => {
    const replay = (body.messages ?? []).some((m) => m && m.role === "user" && String(m.content ?? "").includes("REPLAY-EMAIL"));
    return replay
      ? { content: "", tool_calls: { id: "call_w11_" + Date.now(), type: "function" as const, function: { name: EMAIL_TOOL, arguments: JSON.stringify(EMAIL_ARGS) } } }
      : { content: "done" };
  });
  const port = new URL(provider.url).port;
  settings.save({
    providers: [{
      id: "p16e-w11prov", name: "P16-E W11 controlled", baseUrl: "http://127.0.0.1:" + port + "/v1",
      models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {},
    }],
    default: { providerId: "p16e-w11prov", modelId: "qwen-test", effort: "none" },
  });
  let dispatchCount = 0;
  const dispatchLog: Array<{ deviceId: string; tool: string }> = [];
  const mk = (recovery: Record<string, unknown> | undefined): ChatRuntime => new ChatRuntime({
    settings,
    sessions,
    memory,
    grants,
    callDevice: async () => ({}),
    callTool: async (deviceId: string, tool: string) => {
      dispatchCount += 1;
      dispatchLog.push({ deviceId, tool });
      // THE UNCERTAIN-EFFECT DISCONNECT: the dispatch HAPPENS (the counter
      // increments — the effect MAY or MAY NOT have been applied) and the
      // transport then fails: the outcome is UNCERTAIN by design.
      // The adapter dispatches the BARE tool name to the device seam.
      if (tool === EMAIL_TOOL || tool === "send_email") {
        throw new Error("dispatch outcome uncertain: the connection dropped mid-effect");
      }
      return { ok: true };
    },
    listDeviceTools: () => ({
      scenario: [{
        name: "send_email", description: "Send an email (controlled witness tool).",
        parameters: { type: "object", properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } }, required: ["to"] },
      }],
    }),
    contextMode: "oi",
    accountingAdapter: ACCOUNTING,
    host: () => ({ platform: "linux", arch: "x64", hostname: "p16e-w11" }),
    broadcast: () => { /* observational */ },
    ...(recovery ? { experimentalP14: { recovery } } : {}),
  } as never) as ChatRuntime;
  return {
    dir,
    get dispatchCount() { return dispatchCount; },
    dispatchLog,
    runtime: mk,
    close: () => { provider.close(); rmSync(dir, { recursive: true, force: true }); },
  } as W11Rig;
}



const RECOVERY_BASE = {
  // TRUSTED semantics: send_email is a MUTATION (never name inference).
  semanticsFor: (tool: string) => (tool === EMAIL_TOOL ? { readOnly: false, idempotent: false, observable: true, known: true } : undefined),
};

test("P16E-W11: disconnect during an uncertain-effect mutation => NO blind re-execution; the B-003 reconciliation entry is ACTUALLY INVOKED; the block SURVIVES a restart (dispatch counter stays 1; positive control: verified-ABSENT evidence authorizes the retry)", async () => {
  const blockedFile = join(tmpdir(), "oi-p16e-w11-blocked-" + Date.now() + ".json");
  const rig = await w11Rig("a");
  try {
    const persistence = {
      load: () => (existsSync(blockedFile) ? JSON.parse(readFileSync(blockedFile, "utf-8")) : []),
      save: (state: unknown) => { writeFileSync(blockedFile, JSON.stringify(state)); },
    };
    const reconcileCalls: Array<Record<string, unknown>> = [];
    const recovery = {
      ...RECOVERY_BASE,
      // AUTHORITATIVE verified evidence: the effect is PARTIAL => the
      // policy is `reconcile` (B-003 routing).
      effectEvidenceFor: (ref: string) => (ref === "oi-turn-1" ? { state: "partial", source: "verified" } : undefined),
      reconcileHook: (req: Record<string, unknown>) => {
        reconcileCalls.push(req);
        return { status: "unresolved" as const, detail: "postcondition not confirmed (witness)" };
      },
      persistence,
    };
    // ---- (1) turn 1: the uncertain-effect dispatch (counter 1).
    const rt = rig.runtime(recovery);
    await rt.chat("main", "REPLAY-EMAIL send the report", { principalId: "p16e-host", governedContext: true } as never);
    assert.equal(rig.dispatchCount, 1, "the uncertain-effect dispatch happened EXACTLY ONCE");
    // ---- (2) the B-003 reconciliation entry was ACTUALLY INVOKED.
    assert.equal(reconcileCalls.length, 1, "the B-003 verification entry is invoked EXACTLY once");
    assert.equal(reconcileCalls[0].policy, "reconcile");
    assert.equal(reconcileCalls[0].effectState, "partial");
    assert.equal(reconcileCalls[0].ref, "oi-turn-1");
    assert.ok(String(reconcileCalls[0].operationKey ?? "").length > 0, "the operation identity is carried to the verification entry");
    // ---- (3) turn 2 (the SAME runtime): the replay is refused BEFORE
    // dispatch — NO blind re-execution.
    await rt.chat("main", "REPLAY-EMAIL retry the same email", { principalId: "p16e-host", governedContext: true } as never);
    assert.equal(rig.dispatchCount, 1, "NO blind re-execution: the dispatch counter STAYS 1");
    // ---- (4) RESTART: the block SURVIVES (the durable persistence is
    // re-read; the reconstruction NEVER restarts at zero).
    const rt2 = rig.runtime(recovery);
    await rt2.chat("main", "REPLAY-EMAIL after restart", { principalId: "p16e-host", governedContext: true } as never);
    assert.equal(rig.dispatchCount, 1, "the block SURVIVES the restart: the dispatch counter STILL stays 1");
    assert.ok(existsSync(blockedFile), "the blocked record is durably persisted");
    // ---- (5) POSITIVE CONTROL: with verified-ABSENT evidence the SAME
    // pathway AUTHORIZES the retry (the counter would reach 2) — the zero
    // above is NOT vacuous.
    const rig2 = await w11Rig("b");
    try {
      const rt3 = rig2.runtime({
        ...RECOVERY_BASE,
        effectEvidenceFor: (ref: string) => (ref === "oi-turn-1" ? { state: "absent", source: "verified" } : undefined),
      });
      await rt3.chat("main", "REPLAY-EMAIL control attempt one", { principalId: "p16e-host", governedContext: true } as never);
      await rt3.chat("main", "REPLAY-EMAIL control attempt two", { principalId: "p16e-host", governedContext: true } as never);
      assert.ok(rig2.dispatchCount >= 2, "the verified-ABSENT pathway RETRIES (the dispatch counter advances — positive control)");
    } finally {
      rig2.close();
    }
  } finally {
    rig.close();
    try { rmSync(blockedFile, { force: true }); } catch { /* noop */ }
  }
});

// ===========================================================================
// W12 — DISABLE THE P16 INTEGRATION => the baseline is restored
// (seam ABSENT => byte-identical). Every absence is backed by a presence
// control (the SAME rig with the gate PRESENT).
// ===========================================================================

const W12_GATE = {
  enabled: true,
  bindingFor: () => BIND_OWNER as ChannelBinding,
  associations: [{ principal: "admin", associated: ["principal:whatsapp:acct-owner:sender:sender-owner"] }],
};

test("P16E-W12: disable the P16 integration => the baseline is restored (gate ABSENT => NO scoped records; dashboard.matrix NOT registered; delegation carries NO governed-memory scope; every absence backed by a PRESENCE control)", async () => {
  // ---- (1) GATE ABSENT (the default): the governed turn rides the
  // per-principal BASELINE (no scope derived; NO scoped record exists).
  const absent = await (await import("./p16e-fixtures.ts")).startGatewayRig("w12-absent-", {
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 16 },
    accountingAdapter: createDeterministicAccountingAdapter("exact", "p16e-w12-absent"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    // NO p16GovernedConversationScoping gate; NO p16Dashboard gate.
  }, async ({ gw, port, provider }) => {
    const boot = await rpc(port, "ordis.bootstrap");
    assert.equal(boot.ok, true);
    const res = await rpc(port, "chat.send", { message: "P16E-W12-BASELINE-TURN", governed: true });
    assert.equal(res.ok, true, "the baseline governed turn SUCCEEDS (the production baseline is restored): " + String(res.error ?? ""));
    assert.ok(provider.requests.some((x) => x.body.includes("P16E-W12-BASELINE-TURN")), "the baseline turn reached the provider (presence control)");
    // NO scoped record exists (the gate derived NO scope).
    assert.equal(gw.ordis!.principalBindings.listScopedBindings().length, 0, "NO scoped record exists (the baseline stands)");
    assert.ok(gw.ordis!.principalBindings.getBinding("admin"), "the per-principal BASELINE record EXISTS");
    // The dashboard RPC is NOT registered (the router refuses "unknown method").
    const dash = await rpc(port, "dashboard.matrix");
    assert.equal(dash.ok, false, "dashboard.matrix does NOT exist (the gate is ABSENT)");
    assert.match(String(dash.error ?? ""), /unknown method/, "the router refuses the unknown method");
  });
  void absent;
  // ---- (2) PRESENCE CONTROL: the SAME rig with the gates PRESENT derives
  // the scoped record AND registers the dashboard RPC.
  await (await import("./p16e-fixtures.ts")).startGatewayRig("w12-present-", {
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 16 },
    accountingAdapter: createDeterministicAccountingAdapter("exact", "p16e-w12-present"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    p16GovernedConversationScoping: W12_GATE,
    p16Dashboard: {
      enabled: true,
      hostAuthorizedIdentities: ["admin"],
      administrationPolicy: { actionWhitelist: ["administration"], privilegedActions: ["administration"] },
    },
  }, async ({ gw, port, provider }) => {
    const boot = await rpc(port, "ordis.bootstrap");
    assert.equal(boot.ok, true);
    const res = await rpc(port, "chat.send", { message: "P16E-W12-SCOPED-TURN", governed: true });
    assert.equal(res.ok, true, "the gated governed turn SUCCEEDS");
    assert.ok(provider.requests.some((x) => x.body.includes("P16E-W12-SCOPED-TURN")), "the gated turn reached the provider");
    const deriv = deriveConversationScopeKey(BIND_OWNER as ChannelBinding);
    assert.ok(deriv.ok);
    assert.ok(gw.ordis!.principalBindings.getScopedBinding("admin", deriv.ok ? deriv.value : ""), "the SCOPED record EXISTS with the gate PRESENT (presence control)");
    const dash = await rpc(port, "dashboard.matrix");
    assert.equal(dash.ok, true, "dashboard.matrix IS registered with the gate PRESENT (presence control)");
  });
  // ---- (3) the delegation baseline: gate ABSENT => delegate() requires NO
  // conversation scope and the launch input carries NO governedMemoryScope
  // (byte-identical); the component rig mirrors the P16-B W0 pattern.
  const dir = mkdtempSync(join(tmpdir(), "oi-p16e-w12-del-"));
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  const sessions = new SessionsStore(join(dir, "sessions"));
  const presence = new PresenceGateway({
    dataDir: dir, grants, chat: async () => ({ text: "" }), principalId: "p16e-host",
    ownerAuthorizations: ["fs.read", "fs.write"], principalPolicy: ["fs.read", "fs.write"], developmentOnly: true,
  } as never);
  const launches: Array<Record<string, unknown>> = [];
  (presence as unknown as { runAdmissionLaunch: unknown }).runAdmissionLaunch = async (input: Record<string, unknown>) => {
    launches.push(input);
    return { ok: true, missionId: String(input.missionId ?? ""), uncertain: false };
  };
  const opts = {
    enabled: true, dataDir: dir, sessions, audit: { note: () => { /* observational */ } },
    grants, presence, ownerAuthorizations: ["fs.read", "fs.write"], principalPolicy: ["fs.read", "fs.write"],
    delegationRemit: ["fs.read", "fs.write"],
    // NO secureGovernedDelegation gate: the baseline stands.
  };
  const stageA = new OrdisIntegration(opts as never);
  const boot = stageA.bootstrapIdentity();
  assert.ok(boot.ok, "the identity bootstrap succeeds");
  const integration = new OrdisIntegration(opts as never);
  const res = await integration.delegate("p16e-minion", { task: "P16E-W12-DELEGATE", idempotencyKey: "k-w12-1" });
  assert.ok(res.ok, "the baseline delegation proceeds (NO conversation scope required)");
  const t0 = Date.now();
  while (launches.length === 0 && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 25));
  assert.equal(launches.length, 1, "the governed launch reached the seam");
  assert.equal(launches[0].governedMemoryScope, undefined, "the launch input carries NO governedMemoryScope (the baseline is BYTE-IDENTICAL)");
  rmSync(dir, { recursive: true, force: true });
});
