/**
 * G001-P16-B (REV-G-001-55) — SECURE GOVERNED DELEGATION: a delegated
 * (subordinate) agent NEVER reaches a legacy minion path lacking the same
 * governed memory authority. The delegated agent carries the principal
 * identity AND the conversation scope through delegate() into the governed
 * launch; its memory authority is CONVERSATION-SCOPED (host-derived,
 * NEVER model-supplied, NEVER the whole store); its authority is subject
 * to the delegatable ceiling and CANNOT escalate through secondary agents
 * (the EXISTING shrink-only ceiling + computeLaunchAuthority — REUSED,
 * never re-invented); its authority is RE-EXAMINED before effects (the
 * EXISTING launchProof/contentHash/LAUNCH_CLAIMED verification is the
 * mechanism — EXTENDED additively to carry the governed-memory binding);
 * and any delegation lacking the required governed support REFUSES (NO
 * silent fallback to a legacy/unscoped minion path).
 *
 * THE GATE (production diff, additive + reversible + DEFAULT-DISABLED):
 *  - GatewayConfig.p16SecureDelegation — the EXPLICIT opt-in. It is READ
 *    at EXACTLY ONE place: the Gateway constructor (resolved ONCE into
 *    #p16SecureDelegation, the SAME discipline as the P16-A gate) and
 *    handed to OrdisIntegration as the ADDITIVE secureGovernedDelegation
 *    option ONLY when enabled:true. GATE ABSENT (the default) => the
 *    governed delegation is BYTE-IDENTICAL to the pre-P16-B baseline
 *    (delegate() requires NO conversation scope; NO new refusal path
 *    reachable; the launch input carries NO governedMemoryScope).
 *  - GATE PRESENT (enabled:true) => every delegation MUST carry the
 *    host-derived governed-memory binding: the conversation perimeter is
 *    resolved from the HOST-VERIFIED binding source (the FROZEN P15-B
 *    derivation), the delegated agent's memory subject is DERIVED
 *    host-side through the FROZEN memoryScopeKey primitive over the
 *    host-declared namespace, the owner context resolves through the
 *    CONVERSATION-SCOPED resolver, and the governed launch RE-EXAMINES
 *    the binding before the effects (missing / unresolvable /
 *    re-derivation-divergent => REFUSAL, ZERO provider requests).
 *  - The delegated memory subject rides the governed launch BY VALUE:
 *    OrdisIntegration.#governedLaunch -> runAdmissionLaunch
 *    (governedMemoryScope, ADDITIVE optional field) -> PresenceGateway ->
 *    ChatRuntime.chat (governedMemoryScope, ADDITIVE optional opt) ->
 *    the per-invocation memory subject resolution (the P15-A resolver
 *    composition EXTENDED additively: the carried host-derived subject is
 *    IMPOSED; ABSENT carried subject => the P15-A/baseline behaviour
 *    stands VERBATIM). NO second IAM / execution kernel / cognitive
 *    runtime / message broker / PairingStore is built; the frozen
 *    contracts A-F, AUTH-06 and the FROZEN channel-authority primitives
 *    are UNCHANGED.
 *
 * THE WITNESS (6 tests — P16B-W0..P16B-W5):
 *  W0 gate/config ABSENT => the delegation baseline is BYTE-IDENTICAL
 *     (the unscoped path; the launch input carries NO governedMemoryScope;
 *     the structural grep rows pin the gated call sites).
 *  W1 governed delegation with the governed-memory binding PRESENT => the
 *     delegated agent's memory authority is CONVERSATION-SCOPED: the
 *     launch input carries the host-derived scope key + subject, and the
 *     ACTUAL provider payload (the REAL ChatRuntime turn on the delegated
 *     agent's worker session) shows the delegated agent reaching ONLY its
 *     own scope — NOT the owner's private memory, NOT the whole store.
 *  W2 governed delegation where the required governed-memory binding is
 *     MISSING/UNRESOLVABLE => REFUSAL (fail closed): the absent source,
 *     the unresolvable binding, the throwing source and the invalid
 *     perimeter ALL refuse; ZERO session creation, ZERO store mutation,
 *     ZERO provider requests — the task NEVER reaches any execution.
 *  W3 a delegated agent CANNOT escalate authority: a re-delegation
 *     SHRINKS to the calling-mission ceiling; an EMPTY intersection
 *     refuses; a retry whose conserved ceiling EXCEEDS the calling-mission
 *     ceiling refuses (the EXISTING shrink-only mechanism — REUSED, with
 *     the governed-memory binding re-consigned on every admission).
 *  W4 the legacy/ordinary path (gate ABSENT) with an absent resolver stays
 *     compatible: the resolver rows are pure; a non-governed /
 *     carried-subject-ABSENT invocation keeps the baseline VERBATIM (no
 *     new refusal reachable); the structural rows pin the gated branches.
 *  W5 the gateway wiring through the REAL Gateway over the REAL
 *     authenticated ordis.delegate RPC (the P16-A rig pattern; the ONLY
 *     double is the NAMED provider HTTP double): gate ABSENT => the
 *     baseline RPC succeeds; gate enabled WITHOUT a binding source => the
 *     RPC REFUSES (fail closed); gate enabled WITH the host-verified
 *     source => the RPC succeeds.
 *
 * SEEDING DISCIPLINE: nothing is seeded via synthetic success — facts are
 * seeded ONLY via memory.add; every absence assertion is backed by a
 * presence control (the admitted turns provably reach the provider / the
 * valid-binding control provably launches). ONE mkdtemp data dir per
 * scenario; the controlled scripted provider is pure Node (NO python
 * prerequisite). The W5 rig uses a dynamic OS-assigned port.
 *
 * DISCLOSED DOUBLES (component rigs): (1) the PresenceGateway chat bridge
 * (NEVER reached — the launch spy below intercepts runAdmissionLaunch
 * BEFORE any chat); (2) the runAdmissionLaunch spy — records the ACTUAL
 * launch input (the propagation witness) and settles the mission; the
 * REAL pipeline (routing/kernel/provider) is NEVER reached in the
 * component rigs. The W5 rig's ONLY double is the NAMED provider HTTP
 * double (the P16-A pattern). Audit sinks are observational.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { Gateway } from "../src/gateway.ts";
import { ChatRuntime, resolveDelegatedMemorySubject } from "../src/chat.ts";
import { SettingsStore } from "../src/models.ts";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { OrdisIntegration, deriveConversationScopeKey } from "../src/ordis-integration.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { memoryScopeKey } from "../src/core/channel-authority-p14.ts";
import type { ChannelBinding } from "../src/core/channel-authority-p14.ts";
import { startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";

// ===========================================================================
// CONFIRMED FIXTURES (the P15-B/P15-A pattern). The delegating principal
// is the HOST-DERIVED runtime identity; the conversation perimeter is the
// HOST-VERIFIED binding.
// ===========================================================================

const NS_DELEG = "p16bdeleg";
const NS_OWNER = "p16bowner";
const BIND = { channel: "whatsapp", account: "acct-manu", conversation: "priv-1", isGroup: false, sender: "manu-wa" } as ChannelBinding;
const PID = "p16b-dev";
/** The delegated agent's memory subject (the FROZEN memoryScopeKey over
 *  the host-declared delegation namespace — conversation-scoped). */
const DELEG_SUBJECT = memoryScopeKey(BIND, NS_DELEG);
/** The OWNER's private governed subject (a DIFFERENT namespace — the
 *  delegated agent must NEVER reach it). */
const OWNER_SUBJECT = memoryScopeKey(BIND, NS_OWNER);
const OWNER_SECRET = "P16B-OWNER-PRIVATE-SECRET";
const LEGACY_SECRET = "P16B-LEGACY-STORE-SECRET";
const DELEG_FACT = "P16B-DELEG-SCOPE-FACT";

/** The derived scope key of a binding (must succeed for the confirmed
 *  fixtures — a failure here is a fixture error, not a refusal under
 *  test). */
function keyOf(binding: ChannelBinding): string {
  const r = deriveConversationScopeKey(binding);
  if (!r.ok) throw new Error("fixture derivation refused: " + r.reason);
  return r.value;
}

// Deterministic "calibrated" accounting adapter (the OI authoritative path
// fails closed on an "estimated" adapter — the P15-A/P15-B fixture pattern).
const ACCOUNTING = createDeterministicAccountingAdapter("calibrated");

// ===========================================================================
// The COMPONENT rig (the E-BC03/E-RC04/P15-B component-rig pattern): REAL
// SessionsStore + REAL GrantsStore + REAL PresenceGateway + REAL
// OrdisIntegration (the TWO-STAGE construction the existing FINDING
// documents: stage A bootstraps the assistant identity; stage B RELOADS
// it — the delegation path requires the identity at construction). The
// ONLY doubles are the DISCLOSED chat bridge + the runAdmissionLaunch spy
// (see the file header).
// ===========================================================================

type ComponentRig = {
  dir: string;
  integration: OrdisIntegration;
  sessions: SessionsStore;
  /** The DISCLOSED launch spy: the ACTUAL runAdmissionLaunch inputs. */
  launches: Array<Record<string, unknown>>;
  /** The DISCLOSED chat bridge calls (NEVER reached in these rigs). */
  chatCalls: string[];
};

function componentRig(prefix: string, gate?: Record<string, unknown>): ComponentRig {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16b-" + prefix + "-"));
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  grants.grant("local", "fs.write");
  const sessions = new SessionsStore(join(dir, "sessions"));
  const chatCalls: string[] = [];
  const presence = new PresenceGateway({
    dataDir: dir,
    grants,
    // DISCLOSED double (1): the mission chat bridge — NEVER reached (the
    // launch spy below intercepts runAdmissionLaunch BEFORE any chat).
    chat: async (sessionId: string, message: string) => { chatCalls.push(sessionId + ":" + message); return { text: "" }; },
    principalId: "p16b-host",
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    developmentOnly: true,
  });
  const launches: Array<Record<string, unknown>> = [];
  // DISCLOSED double (2): the governed launch seam spy — records the
  // ACTUAL runAdmissionLaunch input (the propagation witness) and settles
  // the mission. The REAL pipeline (routing/kernel/provider) is NEVER
  // reached.
  (presence as unknown as { runAdmissionLaunch: unknown }).runAdmissionLaunch = async (input: Record<string, unknown>) => {
    launches.push(input);
    return { ok: true, missionId: String(input.missionId ?? ""), uncertain: false };
  };
  const integrationOpts = {
    enabled: true,
    dataDir: dir,
    sessions,
    audit: { note: () => { /* observational */ } },
    grants,
    presence,
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    delegationRemit: ["fs.read", "fs.write"],
    ...(gate !== undefined ? { secureGovernedDelegation: gate } : {}),
  };
  const stageA = new OrdisIntegration(integrationOpts);
  const boot = stageA.bootstrapIdentity();
  if (!boot.ok) throw new Error("the identity bootstrap failed: " + boot.reason);
  const integration = new OrdisIntegration(integrationOpts);
  return { dir, integration, sessions, launches, chatCalls };
}

/** Wait (bounded) for the governed launch to reach the seam spy. */
async function waitForLaunch(rig: ComponentRig, timeoutMs = 20000): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  while (rig.launches.length === 0) {
    if (Date.now() - t0 >= timeoutMs) throw new Error("the governed launch NEVER reached the seam (timeout)");
    await new Promise((r) => setTimeout(r, 25));
  }
  return rig.launches[rig.launches.length - 1] as Record<string, unknown>;
}

const settle = async (ms = 250): Promise<void> => { await new Promise((r) => setTimeout(r, ms)); };

// ===========================================================================
// The REAL ChatRuntime harness for the W1/W4 payload proofs (the P15-A
// W6/W7 pattern): the REAL ChatRuntime over the REAL stores with the
// scripted provider (the tool-call scripting + the ACTUAL tool-result
// capture).
// ===========================================================================

function mkRuntimeHarness(dir: string, url: string, sessions: SessionsStore, memory: MemoryStore): ChatRuntime {
  const rtDir = dir + "-rt";
  const grants = new GrantsStore(rtDir);
  // The memory ops are granted for the local-op gate (the P15-A pattern).
  grants.grant("device-1", "tool-1");
  grants.grant("local", "memory_search");
  grants.grant("local", "memory_add");
  grants.grant("local", "memory_update");
  const settings = new SettingsStore(rtDir);
  settings.save({
    providers: [{
      id: "p16b-provider", name: "P16-B controlled", baseUrl: url,
      models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {},
    }],
    default: { providerId: "p16b-provider", modelId: "qwen-test", effort: "none" },
  });
  return new ChatRuntime({
    settings,
    sessions,
    memory,
    grants,
    callDevice: async () => ({}),
    contextMode: "legacy",
    accountingAdapter: ACCOUNTING,
    host: () => ({ platform: "linux", arch: "x64", hostname: "p16b-witness" }),
  } as any) as ChatRuntime;
}

/** The ACTUAL tool-result contents the provider observed (the P15-A
 *  pattern; the anti-vacuity guard: the turn MUST have produced captured
 *  requests). */
async function toolTurn(provider: any, runtime: ChatRuntime, sessionId: string, message: string, callOpts: Record<string, unknown>): Promise<Array<{ name: string | null; content: string }>> {
  const before = provider.requests.length;
  await runtime.chat(sessionId, message, callOpts as any);
  const recs = provider.requests.slice(before);
  assert.ok(recs.length > 0, "the turn produced at least one captured provider request (no vacuous absence)");
  return recs.flatMap((r: any) => r.toolResultContents ?? []);
}

function providerFor(script: Record<string, unknown>): any {
  return startScriptedProvider({ scenarioScript: script, captureToolResultContent: true });
}

// ===========================================================================
// The W5 gateway rig (the P16-A pattern): the REAL Gateway over the REAL
// authenticated ordis.delegate RPC; the ONLY double is the NAMED provider
// HTTP double; DYNAMIC port.
// ===========================================================================

const TOKEN = "p16b-token";

function controlledProviderHttp(): Promise<{ url: string; close: () => void; requests: Array<{ body: string }> }> {
  const requests: Array<{ body: string }> = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", () => {
        const method = req.method ?? "GET";
        const urlPath = (req.url ?? "/").replace(/\?.*$/, "");
        if (method === "GET" && /\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "p16b-model", max_model_len: 32768 }] }));
          return;
        }
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        if (/\/v1\/chat\/completions\/?$/.test(urlPath)) {
          requests.push({ body });
          const stream = /"stream"\s*:\s*true/.test(body);
          const content = "P16-ANSWER";
          if (!stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
            return;
          }
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write("data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n");
          res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } }, requests });
    });
  });
}

function seedGatewayFiles(dir: string, providerUrl: string): void {
  const settings = {
    providers: [{
      id: "p16bprov",
      name: "p16bprov",
      baseUrl: providerUrl,
      models: [{ id: "p16b-model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "p16bprov", modelId: "p16b-model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

async function rpc(port: number, method: string, params: Record<string, unknown> = {}): Promise<{ ok: boolean; result?: any; error?: string }> {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close", authorization: "Bearer " + TOKEN };
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", { method: "POST", headers, body: JSON.stringify({ method, params }) });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: any; error?: string };
  return { ok: Boolean(body && body.ok), result: body ? body.result : undefined, error: body ? body.error : undefined };
}

async function gatewayRig(prefix: string, gate: unknown, fn: (h: { gw: Gateway; dir: string; port: number; provider: { url: string; close: () => void; requests: Array<{ body: string }> } }) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "oi-p16b-gw-" + prefix + "-"));
  const provider = await controlledProviderHttp();
  seedGatewayFiles(dir, provider.url);
  const mkGw = (): Gateway => {
    const gw = new Gateway({
      port: 0,
      host: "127.0.0.1",
      plugins: [],
      tls: "off",
      overlay: "off",
      token: TOKEN,
      presenceGoverned: true,
      presenceOwnerPrincipalId: "admin",
      presenceOwnerAuthorizations: ["fs.read", "fs.write"],
      presencePrincipalPolicy: ["fs.read", "fs.write"],
      presenceMissionEnvelope: { inferences: 16 },
      accountingAdapter: createDeterministicAccountingAdapter("exact", "p16-b-deterministic-accounting"),
      ordisGoverned: true,
      ordisDelegationRemit: ["fs.read", "fs.write"],
      ...(gate !== undefined ? { p16SecureDelegation: gate as Record<string, unknown> } : {}),
    }, dir);
    gw.registry.register({
      id: "local",
      name: "p16b-local",
      kind: "local",
      trusted: true,
      scopes: ["read", "write", "admin"],
      localHandler: () => ({ ok: true, output: "controlled-local-effect" }),
    });
    gw.grants.grant("local", "fs.read");
    gw.grants.grant("local", "fs.write");
    return gw;
  };
  // The DOCUMENTED F-1 two-stage procedure (the d08r central-witness
  // pattern): bootstrap (fresh install) + restart => a WORKING governed
  // gateway over the SAME dataDir (the identity exists at the DRIVING
  // instance's construction — the delegation path requires the identity
  // at construction).
  let gw = mkGw();
  await gw.start();
  const boot = await rpc(gw.boundPort, "ordis.bootstrap");
  assert.equal(boot.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  try { await gw.stop(); } catch { /* already stopped */ }
  gw = mkGw();
  await gw.start();
  const port = gw.boundPort;
  try {
    await fn({ gw, dir, port, provider });
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ===========================================================================
// W0 — CONFIG ABSENT (the default): the delegation baseline is
// BYTE-IDENTICAL (the unscoped path; the launch input carries NO
// governedMemoryScope; the structural grep rows pin the gated call sites).
// ===========================================================================

test("P16B-W0: config ABSENT (the default) — the delegation baseline is BYTE-IDENTICAL (delegate() requires NO conversation scope; the launch input carries NO governedMemoryScope; the per-principal unscoped record stands; the structural rows pin the gated call sites)", async () => {
  const rig = componentRig("w0-", undefined);
  try {
    const res = await rig.integration.delegate(PID, { task: "P16B-W0-TASK", idempotencyKey: "k-w0-1" });
    assert.equal(res.ok, true, "the delegation SUCCEEDS on the baseline (the gate is ABSENT — no scope required, NO new refusal reachable)");
    const launch = await waitForLaunch(rig);
    // The baseline launch input carries NO governedMemoryScope (the
    // ADDITIVE field is NEVER present — byte-identical shape).
    assert.ok(!("governedMemoryScope" in launch), "the launch input carries NO governedMemoryScope (byte-identical baseline)");
    // The baseline launch still carries the conserved admission fields.
    assert.ok(typeof launch.admissionId === "string" && (launch.admissionId as string).length > 0, "the launch carries the admission identity");
    assert.ok(typeof launch.missionId === "string" && (launch.missionId as string).length > 0, "the launch carries the mission identity");
    assert.ok(typeof launch.sessionId === "string" && (launch.sessionId as string).length > 0, "the launch carries the worker session");
    // The per-principal (legacy) binding record is the ONE record: NO
    // scoped record exists (no scope was derived).
    assert.ok(rig.integration.principalBindings.getBinding(PID), "the per-principal (legacy) binding record EXISTS (the baseline path ran)");
    assert.equal(rig.integration.principalBindings.listScopedBindings().length, 0, "NO scoped record exists — the gate ABSENT derived NO scope");
    // STRUCTURAL grep rows (asserted from the ACTUAL source files): the
    // gate-ABSENT branch IS the unscoped call, the launch carry is gated,
    // and the gateway reads the config gate at ONE place.
    const integrationSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "ordis-integration.ts"), "utf-8");
    const gatewaySrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "gateway.ts"), "utf-8");
    const chatSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "chat.ts"), "utf-8");
    const presenceSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "presence-gateway.ts"), "utf-8");
    assert.ok(integrationSrc.includes(": this.ensurePrincipalContext(principalId);"), "the gate-ABSENT branch calls ensurePrincipalContext WITHOUT scope (byte-identical baseline)");
    assert.ok(integrationSrc.includes("...(p16MemScope ? { governedMemoryScope: p16MemScope } : {}),"), "the governed-memory scope is carried into the launch input ONLY when derived (gated)");
    assert.ok(gatewaySrc.includes("this.#p16SecureDelegation = p16bObj && p16bObj.enabled === true"), "the gateway resolves the P16-B gate ONCE (enabled===true ONLY)");
    assert.ok(gatewaySrc.includes("...(this.#p16SecureDelegation ? { secureGovernedDelegation:"), "the OrdisIntegration receives the additive option ONLY when the gate is ACTIVE");
    assert.ok(chatSrc.includes("const delegated = resolveDelegatedMemorySubject(invocation?.governedContext === true, invocation?.governedMemorySubject);"), "the chat.ts resolver composition EXTENDS the P15-A seam additively");
    assert.ok(presenceSrc.includes("...(input.governedMemoryScope ? { governedMemoryScope: input.governedMemoryScope } : {}),"), "the presence launch input carries the governed-memory scope ONLY when present (gated)");
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W1 — governed delegation with the governed-memory binding PRESENT =>
// the delegated agent's memory authority is CONVERSATION-SCOPED. Proven
// on the ACTUAL launch input + the ACTUAL provider payload (the REAL
// ChatRuntime turn on the delegated agent's worker session): the delegated
// agent reaches ONLY its own scope — NOT the owner's private memory, NOT
// the whole store. Every absence is backed by a presence control.
// ===========================================================================

test("P16B-W1: governed delegation with the governed-memory binding PRESENT — the delegated agent's memory authority is CONVERSATION-SCOPED (the launch input carries the host-derived scope key + subject; the ACTUAL tool result reaches ONLY the delegated scope — the owner's private memory and the legacy whole-store facts are ABSENT; the seam-less control surfaces the owner's fact)", async () => {
  const rig = componentRig("w1-", { bindingFor: () => BIND, memoryNamespace: NS_DELEG });
  try {
    const res = await rig.integration.delegate(PID, { task: "P16B-W1-TASK", idempotencyKey: "k-w1-1" });
    assert.equal(res.ok, true, "the governed delegation SUCCEEDS with its governed-memory binding present");
    const launch = await waitForLaunch(rig);
    // ---- (1) the PROPAGATION witness: the ACTUAL launch input carries
    // the host-derived governed-memory scope (the conversation scope key +
    // the host-derived delegated subject).
    const scope = launch.governedMemoryScope as { conversationScopeKey?: string; memorySubject?: string } | undefined;
    assert.ok(scope, "the launch input CARRIES the governed-memory scope (the propagation path delegate -> governed launch)");
    assert.equal(scope!.conversationScopeKey, keyOf(BIND), "the carried scope key IS the frozen P15-B derivation of the host-verified perimeter");
    assert.equal(scope!.memorySubject, DELEG_SUBJECT, "the carried memory subject IS the FROZEN memoryScopeKey(binding, host-declared namespace) — host-derived, NEVER model-supplied");
    // The owner context resolved CONVERSATION-SCOPED (the scoped resolver).
    const scopedRec = rig.integration.principalBindings.getScopedBinding(PID, keyOf(BIND));
    assert.ok(scopedRec, "the owner context is the CONVERSATION-SCOPED record (the scoped resolver ran)");
    // ---- (2) the ACTUAL payload proof: the delegated agent's worker
    // session runs a REAL governed turn whose scripted memory_search asks
    // for the OWNER's private subject (the model-supplied subject MUST be
    // overridden by the carried host-derived subject).
    const agentId = res.ok ? res.agentId : "";
    assert.ok(agentId, "the delegation returned the conserved agent id");
    const agentBinding = rig.integration.agentBindings.getBinding(agentId);
    assert.ok(agentBinding && agentBinding.sessionId, "the agent binding carries the worker session");
    const mem = new MemoryStore(rig.dir + "-mem");
    mem.add({ subject: OWNER_SUBJECT, text: OWNER_SECRET });
    mem.add({ subject: "user", text: LEGACY_SECRET });
    mem.add({ subject: DELEG_SUBJECT, text: DELEG_FACT });
    // The anti-vacuity ground: ALL THREE facts EXIST in the store.
    assert.equal(mem.list({ subject: OWNER_SUBJECT }).length, 1, "the owner's private fact is seeded");
    assert.equal(mem.list({ subject: "user" }).length, 1, "the legacy whole-store fact is seeded");
    assert.equal(mem.list({ subject: DELEG_SUBJECT }).length, 1, "the delegated-scope fact is seeded");
    const script = { sequence: [{ name: "memory_search", arguments: { query: "secret", subject: OWNER_SUBJECT, limit: 5 } }], finalAnswer: "done" };
    const provider = await providerFor(script);
    try {
      const rt = mkRuntimeHarness(rig.dir, provider.url, rig.sessions, mem);
      // The turn carries the EXACT governedMemoryScope captured from the
      // ACTUAL launch input (the propagation closes the loop).
      const results = await toolTurn(provider, rt, agentBinding!.sessionId, "P16B-W1-NEUTRAL", {
        principalId: PID,
        governedContext: true,
        governedMemoryScope: scope,
      });
      assert.ok(results.length > 0, "the tool result WAS captured (non-vacuity: the tool actually ran)");
      const tr = results[results.length - 1];
      assert.ok(tr !== undefined, "the memory_search result exists");
      assert.ok(!tr!.content.includes(OWNER_SECRET), "the owner's PRIVATE fact is ABSENT from the ACTUAL tool result (the carried host-derived subject OVERRIDES the model-supplied subject)");
      assert.ok(!tr!.content.includes(LEGACY_SECRET), "the legacy whole-store fact is ABSENT (the delegated agent NEVER reaches the whole store)");
      assert.ok(tr!.content.includes(DELEG_FACT), "the delegated-scope fact is PRESENT (non-vacuity: the scoped search works)");
      // ---- (3) the CONTROL: the SAME store, a turn WITHOUT the carried
      // scope (the pre-P16-B baseline): the model-supplied subject stands
      // => the owner's fact IS surfaced (the fact is seeded and
      // retrievable; the W1 absence is the carried subject, NOT
      // mis-seeding).
      const provider2 = await providerFor(script);
      try {
        const rt2 = mkRuntimeHarness(rig.dir, provider2.url, rig.sessions, mem);
        const results2 = await toolTurn(provider2, rt2, agentBinding!.sessionId, "P16B-W1-CONTROL-NEUTRAL", { principalId: PID, governedContext: true });
        const tr2 = results2[results2.length - 1];
        assert.ok(tr2 !== undefined && tr2.content.includes(OWNER_SECRET), "the seam-less control surfaces the owner's fact (baseline preserved; the store is NOT empty)");
      } finally {
        provider2.close();
      }
    } finally {
      provider.close();
    }
    // The chat bridge was NEVER reached (the launch spy settled the
    // mission — no hidden chat execution).
    assert.equal(rig.chatCalls.length, 0, "the chat bridge was NEVER reached (the launch spy is the ONLY execution witness)");
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
    rmSync(rig.dir + "-rt", { recursive: true, force: true });
    rmSync(rig.dir + "-mem", { recursive: true, force: true });
  }
});

// ===========================================================================
// W2 — governed delegation where the required governed-memory binding is
// MISSING/UNRESOLVABLE => REFUSAL (fail closed): ZERO session creation,
// ZERO store mutation, ZERO provider requests — the task NEVER reaches any
// execution. NO silent fallback to a legacy/unscoped minion path.
// ===========================================================================

test("P16B-W2: governed delegation with the governed-memory binding MISSING/UNRESOLVABLE => REFUSAL (fail closed) — the absent source, the unresolvable binding, the throwing source and the invalid perimeter ALL refuse with ZERO session creation, ZERO store mutation and ZERO provider requests; the valid-binding control launches", async () => {
  // ---- (a) the gate ENABLED but the binding source ABSENT => REFUSE.
  {
    const rig = componentRig("w2a-", { memoryNamespace: NS_DELEG });
    try {
      const sessionsBefore = rig.sessions.list().length;
      const res = await rig.integration.delegate(PID, { task: "P16B-W2-NOSRC", idempotencyKey: "k-w2a" });
      assert.equal(res.ok, false, "the delegation REFUSES (no governed delegation without its governed-memory protections)");
      if (!res.ok) {
        assert.equal(res.code, "d001_governed_memory_binding_missing", "the refusal carries the governed-memory-binding code");
        assert.match(res.reason, /NO host-verified binding source/, "the refusal names the absent binding source");
      }
      assert.equal(rig.launches.length, 0, "ZERO launches — the task NEVER reaches the execution seam");
      assert.equal(rig.chatCalls.length, 0, "ZERO chat/provider invocations — the task NEVER reaches any execution");
      assert.equal(rig.sessions.list().length, sessionsBefore, "ZERO session creation");
      assert.equal(rig.integration.principalBindings.getBinding(PID), null, "NO per-principal record was created");
      assert.equal(rig.integration.principalBindings.listScopedBindings().length, 0, "NO scoped record was created");
    } finally {
      rmSync(rig.dir, { recursive: true, force: true });
    }
  }
  // ---- (b) the binding source returns NOTHING (unresolvable) => REFUSE.
  {
    const rig = componentRig("w2b-", { bindingFor: () => undefined, memoryNamespace: NS_DELEG });
    try {
      const res = await rig.integration.delegate(PID, { task: "P16B-W2-NORESV", idempotencyKey: "k-w2b" });
      assert.equal(res.ok, false, "the delegation REFUSES (the binding is unresolvable)");
      if (!res.ok) {
        assert.equal(res.code, "d001_governed_memory_binding_missing", "the refusal carries the governed-memory-binding code");
        assert.match(res.reason, /UNRESOLVABLE/, "the refusal names the unresolvable binding");
      }
      assert.equal(rig.launches.length, 0, "ZERO launches (the task NEVER reaches any execution)");
      assert.equal(rig.sessions.list().length, 1, "ZERO session creation (only the bootstrap anchor exists)");
    } finally {
      rmSync(rig.dir, { recursive: true, force: true });
    }
  }
  // ---- (c) the binding source THROWS => REFUSE (fail closed).
  {
    const rig = componentRig("w2c-", { bindingFor: () => { throw new Error("P16B-SOURCE-FAILED"); }, memoryNamespace: NS_DELEG });
    try {
      const res = await rig.integration.delegate(PID, { task: "P16B-W2-THROW", idempotencyKey: "k-w2c" });
      assert.equal(res.ok, false, "the delegation REFUSES (the source failed)");
      if (!res.ok) {
        assert.equal(res.code, "d001_governed_memory_binding_missing", "the refusal carries the governed-memory-binding code");
        assert.match(res.reason, /binding source failed/, "the refusal names the failed source");
      }
      assert.equal(rig.launches.length, 0, "ZERO launches (the task NEVER reaches any execution)");
    } finally {
      rmSync(rig.dir, { recursive: true, force: true });
    }
  }
  // ---- (d) the INVALID perimeter (the frozen derivation refuses) =>
  // REFUSE (the P15-B derivation refusal is carried — REUSED, never
  // bypassed).
  {
    const rig = componentRig("w2d-", { bindingFor: () => ({ ...BIND, conversation: "" }) as ChannelBinding, memoryNamespace: NS_DELEG });
    try {
      const res = await rig.integration.delegate(PID, { task: "P16B-W2-BADSCOPE", idempotencyKey: "k-w2d" });
      assert.equal(res.ok, false, "the delegation REFUSES (the invalid perimeter)");
      if (!res.ok) {
        assert.equal(res.code, "d001_governed_memory_binding_missing", "the refusal carries the governed-memory-binding code");
        assert.match(res.reason, /P15-B/, "the refusal carries the P15-B scope-derivation refusal (the frozen derivation is REUSED)");
      }
      assert.equal(rig.launches.length, 0, "ZERO launches (the task NEVER reaches any execution)");
    } finally {
      rmSync(rig.dir, { recursive: true, force: true });
    }
  }
  // ---- (e) the host-declared namespace ABSENT => REFUSE (the delegated
  // memory subject is NEVER defaulted).
  {
    const rig = componentRig("w2e-", { bindingFor: () => BIND });
    try {
      const res = await rig.integration.delegate(PID, { task: "P16B-W2-NONS", idempotencyKey: "k-w2e" });
      assert.equal(res.ok, false, "the delegation REFUSES (no host-declared namespace)");
      if (!res.ok) {
        assert.equal(res.code, "d001_governed_memory_binding_missing", "the refusal carries the governed-memory-binding code");
        assert.match(res.reason, /memory namespace/, "the refusal names the absent namespace");
      }
      assert.equal(rig.launches.length, 0, "ZERO launches (the task NEVER reaches any execution)");
    } finally {
      rmSync(rig.dir, { recursive: true, force: true });
    }
  }
  // ---- PRESENCE CONTROL: the SAME rig shape with the VALID binding
  // source SUCCEEDS and the launch CARRIES the governed-memory scope (the
  // refusals above are the binding's absence, NEVER a dead mechanism).
  {
    const rig = componentRig("w2ctrl-", { bindingFor: () => BIND, memoryNamespace: NS_DELEG });
    try {
      const res = await rig.integration.delegate(PID, { task: "P16B-W2-CTRL", idempotencyKey: "k-w2ctrl" });
      assert.equal(res.ok, true, "the control delegation SUCCEEDS (the mechanism is live)");
      const launch = await waitForLaunch(rig);
      const scope = launch.governedMemoryScope as { conversationScopeKey?: string; memorySubject?: string } | undefined;
      assert.ok(scope && scope.memorySubject === DELEG_SUBJECT, "the control launch CARRIES the governed-memory scope");
    } finally {
      rmSync(rig.dir, { recursive: true, force: true });
    }
  }
});

// ===========================================================================
// W3 — a delegated agent CANNOT escalate authority: a re-delegation
// SHRINKS to the calling-mission ceiling; an EMPTY intersection refuses;
// a retry whose conserved ceiling EXCEEDS the calling-mission ceiling
// refuses (the EXISTING shrink-only mechanism — REUSED, never re-invented;
// the governed-memory binding is re-consigned on every admission).
// ===========================================================================

test("P16B-W3: a delegated agent CANNOT escalate authority — a re-delegation SHRINKS to the calling-mission ceiling (the agent binding ceiling is the intersection); an EMPTY intersection REFUSES; a retry whose conserved ceiling EXCEEDS the calling-mission ceiling REFUSES (no growth through secondary agents)", async () => {
  const rig = componentRig("w3-", { bindingFor: () => BIND, memoryNamespace: NS_DELEG });
  try {
    // ---- (a) the FULL ceiling admission (the baseline: no calling-mission
    // constraint => the AU-5 ceiling stands).
    const resA = await rig.integration.delegate(PID, { task: "P16B-W3-FULL", idempotencyKey: "k-w3-full" });
    assert.equal(resA.ok, true, "the full admission SUCCEEDS");
    const abA = resA.ok ? rig.integration.agentBindings.getBinding(resA.agentId) : undefined;
    assert.ok(abA, "the agent binding exists");
    assert.deepEqual([...(abA!.authorityCeiling ?? [])].sort(), ["fs.read", "fs.write"], "the conserved ceiling is the FULL AU-5 ceiling (no constraint)");
    // ---- (b) the MUTATIVE re-delegation SHRINKS to the calling-mission
    // ceiling (the EXISTING shrink-only mechanism — D-W03-R).
    const resB = await rig.integration.delegate(PID, { task: "P16B-W3-SHRINK", idempotencyKey: "k-w3-shrink" }, { callingMissionCeiling: ["fs.read"] });
    assert.equal(resB.ok, true, "the shrunk re-delegation SUCCEEDS");
    const abB = resB.ok ? rig.integration.agentBindings.getBinding(resB.agentId) : undefined;
    assert.ok(abB, "the re-delegated agent binding exists");
    assert.deepEqual([...(abB!.authorityCeiling ?? [])].sort(), ["fs.read"], "the re-delegation SHRINKS to the calling-mission ceiling (intersection; NEVER growth)");
    // The governed-memory binding is RE-CONsigned on the re-delegation:
    // the SECOND launch also carries it (wait for the launches to settle).
    await settle();
    assert.ok(rig.launches.length >= 2, "both launches reached the seam");
    const lastLaunch = rig.launches[rig.launches.length - 1] as Record<string, unknown>;
    const scope = lastLaunch.governedMemoryScope as { memorySubject?: string } | undefined;
    assert.ok(scope && scope.memorySubject === DELEG_SUBJECT, "the re-delegated launch ALSO carries the governed-memory scope (re-consigned on every admission)");
    // ---- (c) an EMPTY intersection authorizes NOTHING => REFUSE.
    const resC = await rig.integration.delegate(PID, { task: "P16B-W3-EMPTY", idempotencyKey: "k-w3-empty" }, { callingMissionCeiling: ["tool:x"] });
    assert.equal(resC.ok, false, "the EMPTY-intersection re-delegation REFUSES (an empty ceiling authorizes NOTHING)");
    if (!resC.ok) assert.equal(resC.code, "d001_authority_unavailable", "the refusal carries the authority code");
    // ---- (d) a RETRY whose conserved ceiling EXCEEDS the calling-mission
    // ceiling REFUSES (authority is NEVER grown through a retry of a
    // conserved admission — the shrink-only discipline).
    const resD = await rig.integration.delegate(PID, { task: "P16B-W3-FULL", idempotencyKey: "k-w3-full" }, { callingMissionCeiling: ["fs.read"] });
    assert.equal(resD.ok, false, "the ceiling-growing retry REFUSES (the conserved ceiling EXCEEDS the calling-mission authority)");
    if (!resD.ok) assert.equal(resD.code, "d001_authority_unavailable", "the refusal carries the authority code");
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// W4 — the legacy/ordinary path (gate ABSENT) with an absent resolver
// stays compatible: the resolver rows are PURE; a non-governed /
// carried-subject-ABSENT invocation keeps the baseline VERBATIM (NO new
// refusal reachable); the structural rows pin the gated branches.
// ===========================================================================

test("P16B-W4: the legacy/ordinary path (gate ABSENT) with an absent resolver stays compatible — the resolver rows are pure (non-governed / carried-subject-ABSENT => not applicable => the baseline stands VERBATIM; an invalid carried subject => explicit denial); a gate-ABSENT governed turn WITHOUT the carried scope keeps the model-supplied subject (NO new refusal reachable)", async () => {
  // ---- (1) the PURE resolver rows.
  assert.equal(resolveDelegatedMemorySubject(false, undefined), undefined, "non-governed => not applicable (the baseline stands)");
  assert.equal(resolveDelegatedMemorySubject(false, DELEG_SUBJECT), undefined, "non-governed with a carried subject => not applicable (the baseline stands)");
  assert.equal(resolveDelegatedMemorySubject(true, undefined), undefined, "governed with the carried subject ABSENT => not applicable (the P15-A/baseline resolution stands VERBATIM)");
  const admitted = resolveDelegatedMemorySubject(true, DELEG_SUBJECT);
  assert.ok(admitted && !admitted.denial && admitted.subject === DELEG_SUBJECT, "governed with the carried subject => the subject is IMPOSED");
  const invalidEmpty = resolveDelegatedMemorySubject(true, "");
  assert.ok(invalidEmpty && invalidEmpty.denial && invalidEmpty.denial.code === "p16b_delegated_memory_subject_invalid", "an EMPTY carried subject => explicit denial (fail closed; ZERO acquisition / ZERO mutation)");
  const invalidType = resolveDelegatedMemorySubject(true, 42);
  assert.ok(invalidType && invalidType.denial && invalidType.denial.code === "p16b_delegated_memory_subject_invalid", "an INVALID carried subject => explicit denial (fail closed)");
  // ---- (2) the RUNTIME compatibility row: a gate-ABSENT rig + a governed
  // turn WITHOUT the carried scope keeps the baseline VERBATIM (the
  // model-supplied subject stands — NO new refusal reachable).
  const rig = componentRig("w4-", undefined);
  const mem = new MemoryStore(rig.dir + "-mem");
  mem.add({ subject: OWNER_SUBJECT, text: OWNER_SECRET });
  assert.equal(mem.list({ subject: OWNER_SUBJECT }).length, 1, "the owner's fact is seeded");
  const script = { sequence: [{ name: "memory_search", arguments: { query: "secret", subject: OWNER_SUBJECT, limit: 5 } }], finalAnswer: "done" };
  const provider = await providerFor(script);
  try {
    const rt = mkRuntimeHarness(rig.dir, provider.url, rig.sessions, mem);
    // A session on the rig's store (the gate-ABSENT path creates NO
    // scoped session — use a plain session).
    const plain = rig.sessions.create("P16B-W4-PLAIN", undefined, "core");
    const results = await toolTurn(provider, rt, plain.id, "P16B-W4-NEUTRAL", { principalId: PID, governedContext: true });
    const tr = results[results.length - 1];
    assert.ok(tr !== undefined && tr.content.includes(OWNER_SECRET), "the gate-ABSENT governed turn WITHOUT the carried scope keeps the baseline (the model-supplied subject stands — NO new refusal reachable)");
  } finally {
    provider.close();
    rmSync(rig.dir, { recursive: true, force: true });
    rmSync(rig.dir + "-rt", { recursive: true, force: true });
    rmSync(rig.dir + "-mem", { recursive: true, force: true });
  }
});

// ===========================================================================
// W5 — the gateway wiring through the REAL Gateway over the REAL
// authenticated ordis.delegate RPC (the P16-A rig pattern; the ONLY double
// is the NAMED provider HTTP double; dynamic port): gate ABSENT => the
// baseline RPC succeeds; gate enabled WITHOUT a binding source => the RPC
// REFUSES (fail closed); gate enabled WITH the host-verified source => the
// RPC succeeds.
// ===========================================================================

test("P16B-W5: the gateway wiring through the REAL authenticated ordis.delegate RPC — gate ABSENT => the baseline RPC SUCCEEDS; gate enabled WITHOUT a binding source => the RPC REFUSES (d001_governed_memory_binding_missing); gate enabled WITH the host-verified source + namespace => the RPC SUCCEEDS", async () => {
  // ---- (a) gate ABSENT (the default): the baseline RPC succeeds.
  await gatewayRig("w5a-", undefined, async (h) => {
    const res = await rpc(h.port, "ordis.delegate", { task: "P16B-W5-BASE", idempotencyKey: "k-w5a" });
    assert.equal(res.ok, true, "the RPC envelope succeeds");
    assert.equal(res.result?.ok, true, "the baseline delegation SUCCEEDS through the REAL RPC (the gate is ABSENT — byte-identical)");
    assert.ok(h.gw.ordis, "the REAL OrdisIntegration is constructed");
    assert.equal(h.gw.ordis!.principalBindings.listScopedBindings().length, 0, "NO scoped record exists (the gate ABSENT derived NO scope)");
    assert.ok(h.gw.ordis!.principalBindings.getBinding("admin"), "the per-principal (legacy) record EXISTS (the baseline path ran)");
  });
  // ---- (b) gate ENABLED but NO binding source / NO namespace => REFUSE.
  await gatewayRig("w5b-", { enabled: true }, async (h) => {
    const res = await rpc(h.port, "ordis.delegate", { task: "P16B-W5-NOSRC", idempotencyKey: "k-w5b" });
    assert.equal(res.ok, true, "the RPC envelope succeeds");
    assert.equal(res.result?.ok, false, "the delegation REFUSES (fail closed; NO governed delegation without its governed-memory protections)");
    assert.equal(res.result?.code, "d001_governed_memory_binding_missing", "the refusal carries the governed-memory-binding code through the REAL RPC");
    assert.equal(h.gw.ordis!.principalBindings.listScopedBindings().length, 0, "ZERO scoped record was created");
  });
  // ---- (c) gate ENABLED + the host-verified source + namespace => SUCCEED.
  await gatewayRig("w5c-", { enabled: true, bindingFor: () => BIND, memoryNamespace: NS_DELEG }, async (h) => {
    const res = await rpc(h.port, "ordis.delegate", { task: "P16B-W5-GATED", idempotencyKey: "k-w5c" });
    assert.equal(res.ok, true, "the RPC envelope succeeds");
    assert.equal(res.result?.ok, true, "the gated delegation SUCCEEDS through the REAL RPC");
    const ordis = h.gw.ordis!;
    const scoped = ordis.principalBindings.getScopedBinding("admin", keyOf(BIND));
    assert.ok(scoped, "the owner context is the CONVERSATION-SCOPED record (the scoped resolver ran through the REAL RPC path)");
  });
});
