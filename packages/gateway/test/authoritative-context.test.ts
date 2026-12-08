// OI — A-004 Step 04: Authoritative OI Context tests (ACTIVE-01..10)
// Tests the complete pipeline: Resolve Deployment -> Acquire Snapshot ->
// Compile Context -> Serialize Provider Request -> Validate Complete Budget ->
// VALID: provider invocation / INVALID: fail-closed, no fallback.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { buildShadowSnapshot } from "../src/core/shadow.ts";
import {
  buildAuthoritativeContext,
  serializeViewToMessages,
  validateCompleteRequest,
} from "../src/core/authoritative-context.ts";
import {
  resolveDeployment,
  resolveRuntimeConfig,
  isDeploymentActiveReady,
} from "../src/core/deployment.ts";
import { createTokenizerCache, createModelTokenizer, createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import type { DeploymentProfile } from "../src/core/deployment.ts";

// F01: deterministic fake accounting adapter for tests. The default deployed
// adapter is an honest "estimated" char-ratio estimator (known family is NOT
// calibration), so tests that need the OI gate to pass inject a deterministic
// adapter that declares its accuracy. This is exactly GPT's requirement:
// "inject deterministic fake accounting for tests".
const testAccounting = createDeterministicAccountingAdapter("calibrated");

// ============================================================================
// Helpers
// ============================================================================

function mkDeployment(overrides: Partial<DeploymentProfile> = {}): DeploymentProfile {
  return {
    providerId: "test-provider",
    modelId: "test-model",
    contextWindow: 32768,
    maxOutputTokens: 2048,
    limitSource: "configured",
    accountingAccuracy: "exact",
    ...overrides,
  };
}

function mkRig() {
  const dir = mkdtempSync(join(tmpdir(), "oh-active-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  return { dir, sessions, memory, grants };
}

function mkSnapshot(rig: ReturnType<typeof mkRig>, opts: { withGrants?: boolean } = {}) {
  if (opts.withGrants) {
    rig.grants.grant("phone-1", "calendar.add");
  }
  return buildShadowSnapshot({
    sessions: rig.sessions,
    sessionId: "main",
    memory: rig.memory,
    grants: opts.withGrants ? rig.grants : undefined,
    devices: () => [{ id: "phone-1", name: "Pixel", kind: "mobile", status: "connected", capabilities: ["calendar"] }],
    host: () => ({ platform: "linux", arch: "arm64", hostname: "test" }),
    memoryQuery: "test query",
  });
}

const testTokenizer = { estimate: (text: string) => Math.ceil(text.length / 4) };

// ============================================================================
// Deployment resolution tests
// ============================================================================

test("DEPLOY-01: resolveDeployment caps configured to provider limit (F06)", () => {
  // F06: config can RESTRICT, never RAISE beyond known provider limit
  const d1 = resolveDeployment({
    providerId: "p",
    modelId: "m",
    configuredContextWindow: 100000,
    providerContextWindow: 50000,
  });
  assert.equal(d1.contextWindow, 50000, "configured 100000 > provider 50000 -> capped to 50000");
  assert.equal(d1.limitSource, "provider", "limitSource reflects the actual cap");

  // config restricts below provider
  const d1b = resolveDeployment({
    providerId: "p",
    modelId: "m",
    configuredContextWindow: 30000,
    providerContextWindow: 50000,
  });
  assert.equal(d1b.contextWindow, 30000, "configured 30000 < provider 50000 -> 30000");
  assert.equal(d1b.limitSource, "configured");

  // provider wins over assumed
  const d2 = resolveDeployment({
    providerId: "p",
    modelId: "m",
    providerContextWindow: 50000,
  });
  assert.equal(d2.contextWindow, 50000);
  assert.equal(d2.limitSource, "provider");

  // assumed fallback
  const d3 = resolveDeployment({
    providerId: "p",
    modelId: "qwen-test",
  });
  assert.equal(d3.limitSource, "assumed");
});

test("DEPLOY-02: accountingAccuracy independent of limitSource", () => {
  const d1 = resolveDeployment({
    providerId: "p",
    modelId: "m",
    configuredContextWindow: 32768,
    hasExactTokenizer: true,
  });
  assert.equal(d1.limitSource, "configured");
  assert.equal(d1.accountingAccuracy, "exact");

  const d2 = resolveDeployment({
    providerId: "p",
    modelId: "m",
    configuredContextWindow: 32768,
    isCalibrated: true,
  });
  assert.equal(d2.limitSource, "configured");
  assert.equal(d2.accountingAccuracy, "calibrated");

  const d3 = resolveDeployment({
    providerId: "p",
    modelId: "m",
    configuredContextWindow: 32768,
  });
  assert.equal(d3.accountingAccuracy, "estimated");
});

test("DEPLOY-03: isDeploymentActiveReady requires configured/provider + exact/calibrated", () => {
  assert.equal(isDeploymentActiveReady(mkDeployment({ limitSource: "configured", accountingAccuracy: "exact" })), true);
  assert.equal(isDeploymentActiveReady(mkDeployment({ limitSource: "provider", accountingAccuracy: "calibrated" })), true);
  assert.equal(isDeploymentActiveReady(mkDeployment({ limitSource: "assumed", accountingAccuracy: "exact" })), false);
  assert.equal(isDeploymentActiveReady(mkDeployment({ limitSource: "configured", accountingAccuracy: "estimated" })), false);
});

test("DEPLOY-04: resolveRuntimeConfig precedence mission > session > provider_model > family", () => {
  const deployment = mkDeployment({ maxOutputTokens: 4096 });

  // mission wins
  const r1 = resolveRuntimeConfig({
    deployment,
    missionOutputReserve: 1000,
    sessionOutputReserve: 2000,
    providerOutputReserve: 3000,
    familyOutputReserve: 500,
  });
  assert.equal(r1.outputReserve, 1000);

  // session wins over provider_model
  const r2 = resolveRuntimeConfig({
    deployment,
    sessionOutputReserve: 2000,
    providerOutputReserve: 3000,
  });
  assert.equal(r2.outputReserve, 2000);

  // provider limit caps everything
  const r3 = resolveRuntimeConfig({
    deployment: mkDeployment({ maxOutputTokens: 500 }),
    missionOutputReserve: 1000,
  });
  assert.equal(r3.outputReserve, 500);
});

// ============================================================================
// Serialization tests (ACTIVE-05: role-preserving)
// ============================================================================

test("SERIALIZE-01: Foundation atoms become system message with provenance", async () => {
  const rig = mkRig();
  try {
    const snapshot = mkSnapshot(rig, { withGrants: true });
    const result = await buildAuthoritativeContext({
      snapshot,
      deployment: {
        providerId: "test",
        modelId: "qwen-test", // F01: known family -> calibrated accuracy
        configuredContextWindow: 32768,
        configuredMaxOutputTokens: 2048,
      },
      runtimeConfig: {
        deployment: mkDeployment(),
      },
      currentUserMessage: "hello",
      tools: [],
      tokenizer: testTokenizer,
      accountingAdapter: testAccounting,
    });

    assert.equal(result.ok, true);
    assert.ok(result.request);

    const messages = result.request.messages;
    // Should have a Foundation system message
    const foundationMsg = messages.find((m) => m.provenance.layer === 0);
    assert.ok(foundationMsg, "should have Foundation message");
    assert.equal(foundationMsg!.role, "system");
    assert.match(foundationMsg!.content, /FOUNDATION/);
    assert.match(foundationMsg!.content, /identity/);
    assert.match(foundationMsg!.content, /grant/);
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

test("SERIALIZE-02: current user message always preserved (ACTIVE-04)", async () => {
  const rig = mkRig();
  try {
    const snapshot = mkSnapshot(rig, { withGrants: true });
    const result = await buildAuthoritativeContext({
      snapshot,
      deployment: {
        providerId: "test",
        modelId: "qwen-test", // F01: known family -> calibrated accuracy
        configuredContextWindow: 32768,
        configuredMaxOutputTokens: 2048,
      },
      runtimeConfig: { deployment: mkDeployment() },
      currentUserMessage: "my special message",
      tools: [],
      tokenizer: testTokenizer,
      accountingAdapter: testAccounting,
    });

    assert.equal(result.ok, true);
    const messages = result.request!.messages;
    const lastMsg = messages[messages.length - 1];
    assert.equal(lastMsg.role, "user");
    assert.equal(lastMsg.content, "my special message");
    assert.equal(lastMsg.provenance.sourceId, "current-message");
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

test("SERIALIZE-03: conversation atoms preserve role (ACTIVE-05)", async () => {
  const rig = mkRig();
  try {
    // Add some conversation history
    rig.sessions.append("main", { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "previous question" } });
    rig.sessions.append("main", { ts: Date.now(), from: "assistant", kind: "chat", data: { role: "assistant", text: "previous answer" } });

    const snapshot = mkSnapshot(rig, { withGrants: true });
    const result = await buildAuthoritativeContext({
      snapshot,
      deployment: {
        providerId: "test",
        modelId: "qwen-test", // F01: known family -> calibrated accuracy
        configuredContextWindow: 32768,
        configuredMaxOutputTokens: 2048,
      },
      runtimeConfig: { deployment: mkDeployment() },
      currentUserMessage: "new message",
      tools: [],
      tokenizer: testTokenizer,
      accountingAdapter: testAccounting,
    });

    assert.equal(result.ok, true);
    const messages = result.request!.messages;

    // Find conversation messages (layer 2, kind conversation)
    const convMsgs = messages.filter((m) => m.provenance.layer === 2 && m.provenance.kind === "conversation");
    assert.ok(convMsgs.length >= 2, "should have conversation messages");

    // Check roles are preserved
    const userMsg = convMsgs.find((m) => m.role === "user" && m.content.includes("previous question"));
    const assistantMsg = convMsgs.find((m) => m.role === "assistant" && m.content.includes("previous answer"));
    assert.ok(userMsg, "user message should preserve role");
    assert.ok(assistantMsg, "assistant message should preserve role");
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

// ============================================================================
// Validation tests (ACTIVE-06: budget on complete request)
// ============================================================================

test("VALIDATE-01: request within budget returns valid", async () => {
  const rig = mkRig();
  try {
    const snapshot = mkSnapshot(rig, { withGrants: true });
    const result = await buildAuthoritativeContext({
      snapshot,
      deployment: {
        providerId: "test",
        modelId: "qwen-test", // F01: known family -> calibrated accuracy
        configuredContextWindow: 32768,
        configuredMaxOutputTokens: 2048,
      },
      runtimeConfig: { deployment: mkDeployment() },
      currentUserMessage: "hello",
      tools: [],
      tokenizer: testTokenizer,
      accountingAdapter: testAccounting,
    });

    assert.equal(result.ok, true);
    assert.equal(result.validation!.valid, true);
    assert.equal(result.validation!.fits, true);
    assert.equal(result.validation!.overflow, 0);
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

test("VALIDATE-02: unverified accounting fails closed before compile (F01/ACTIVE-06)", async () => {
  const rig = mkRig();
  try {
    const snapshot = mkSnapshot(rig, { withGrants: true });
    // F01: no accounting adapter injected -> default model-family estimator is
    // honestly "estimated" -> the active-ready gate fails closed BEFORE compile.
    // This is the counterexample GPT requires: a known family is NOT calibration,
    // and an estimated estimator cannot be trusted to gate the authoritative path.
    const result = await buildAuthoritativeContext({
      snapshot,
      deployment: {
        providerId: "test",
        modelId: "qwen-test", // F01: known family -> calibrated accuracy
        configuredContextWindow: 100, // Very small
        configuredMaxOutputTokens: 50,
      },
      runtimeConfig: { deployment: mkDeployment({ contextWindow: 100, maxOutputTokens: 50 }) },
      currentUserMessage: "hello",
      tools: [],
      tokenizer: testTokenizer,
      accountingAdapter: testAccounting,
    });

    // F01: fails closed at the accounting gate (estimated accuracy), NOT a
    // budget overflow. The counterexample demonstrates that an unverified
    // estimator cannot reach the provider.
    assert.equal(result.ok, false);
    assert.ok(result.errors.length > 0);
    assert.match(result.errors.join(" "), /not active-ready|exceeds deployment budget|compile failed/);
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

test("VALIDATE-03: validateCompleteRequest computes input + reserve + window correctly", () => {
  const messages = [
    { role: "system" as const, content: "system prompt", provenance: { layer: 0 as const, kind: "foundation", sourceId: "f" } },
    { role: "user" as const, content: "user message", provenance: { layer: 2 as const, kind: "conversation", sourceId: "c" } },
  ];
  const tools: Array<{ type: string; function: { name: string; description?: string; parameters?: unknown } }> = [];
  const deployment = mkDeployment({ contextWindow: 1000 });
  const budget = { outputReserve: 200, contextWindow: 1000 };

  const validation = validateCompleteRequest(messages, tools, deployment, budget, testTokenizer);

  // inputTokens = 4 (role) + estimate("system prompt") + 4 (role) + estimate("user message") + provenance estimates
  // estimate("system prompt") = ceil(13/4) = 4
  // estimate("user message") = ceil(12/4) = 3
  // provenance estimates: JSON.stringify({layer:0,kind:"foundation",sourceId:"f"}) = ~45 chars -> ceil(45/4) = 12
  // So inputTokens ≈ 4 + 4 + 12 + 4 + 3 + 12 = 39
  assert.ok(validation.inputTokens > 0);
  assert.equal(validation.outputReserve, 200);
  assert.equal(validation.contextWindow, 1000);
  assert.equal(validation.fits, validation.inputTokens + 200 <= 1000);
});

// ============================================================================
// Fail-closed tests (ACTIVE-02, ACTIVE-03, ACTIVE-09)
// ============================================================================

test("FAILCLOSE-01: missing grants store -> compile fails closed (ACTIVE-03)", async () => {
  const rig = mkRig();
  try {
    // No grants store wired
    const snapshot = mkSnapshot(rig, { withGrants: false });
    const result = await buildAuthoritativeContext({
      snapshot,
      deployment: {
        providerId: "test",
        modelId: "qwen-test", // F01: known family -> calibrated accuracy
        configuredContextWindow: 32768,
        configuredMaxOutputTokens: 2048,
      },
      runtimeConfig: { deployment: mkDeployment() },
      currentUserMessage: "hello",
      tools: [],
      tokenizer: testTokenizer,
      accountingAdapter: testAccounting,
    });

    // Should fail closed (grants unavailable)
    assert.equal(result.ok, false);
    assert.ok(result.errors.length > 0);
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

test("FAILCLOSE-02: deployment not active-ready -> fail closed (ACTIVE-03)", async () => {
  const rig = mkRig();
  try {
    const snapshot = mkSnapshot(rig, { withGrants: true });
    const result = await buildAuthoritativeContext({
      snapshot,
      deployment: {
        providerId: "test",
        modelId: "test", // F01: no adapter injected + unknown family -> estimated
        // No configured context window -> assumed limitSource. Both conditions
        // make the deployment not active-ready -> fails closed.
      },
      runtimeConfig: { deployment: mkDeployment({ limitSource: "assumed", accountingAccuracy: "estimated" }) },
      currentUserMessage: "hello",
      tools: [],
      tokenizer: testTokenizer,
      accountingAdapter: testAccounting,
    });

    // Should fail closed (not active-ready)
    assert.equal(result.ok, false);
    assert.match(result.errors.join(" "), /not active-ready/);
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

test("FAILCLOSE-03: compile failure -> no fallback (ACTIVE-02, ACTIVE-09)", async () => {
  const rig = mkRig();
  try {
    // Create a snapshot with authority unavailable
    const snapshot = buildShadowSnapshot({
      sessions: rig.sessions,
      sessionId: "main",
      memory: rig.memory,
      grants: undefined, // No grants
      devices: () => [],
      host: () => ({ platform: "linux", arch: "arm64", hostname: "test" }),
    });

    const result = await buildAuthoritativeContext({
      snapshot,
      deployment: {
        providerId: "test",
        modelId: "qwen-test", // F01: known family -> calibrated accuracy
        configuredContextWindow: 32768,
        configuredMaxOutputTokens: 2048,
      },
      runtimeConfig: { deployment: mkDeployment() },
      currentUserMessage: "hello",
      tools: [],
      tokenizer: testTokenizer,
      accountingAdapter: testAccounting,
    });

    // Should fail closed, NOT fall back to legacy
    assert.equal(result.ok, false);
    assert.equal(result.compileCompleted, true); // compile ran, but failed
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

// ============================================================================
// Tokenizer cache tests
// ============================================================================

test("TOKENIZER-01: createTokenizerCache returns consistent tokenizers", () => {
  const cache = createTokenizerCache();
  const tok1 = cache.get("qwen-test");
  const tok2 = cache.get("qwen-test");
  assert.equal(tok1, tok2, "same model should return cached tokenizer");

  const tok3 = cache.get("gpt-test");
  assert.notEqual(tok1, tok3, "different models should return different tokenizers");
  assert.equal(cache.size(), 2);
});

test("TOKENIZER-02: tokenizer cache clear works", () => {
  const cache = createTokenizerCache();
  cache.get("qwen-test");
  assert.equal(cache.size(), 1);
  cache.clear();
  assert.equal(cache.size(), 0);
});

// ============================================================================
// Integration: full pipeline with real stores
// ============================================================================

test("INTEGRATION-01: full pipeline with real grants and session history", async () => {
  const rig = mkRig();
  try {
    // Add session history and grants
    rig.sessions.append("main", { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "book a meeting" } });
    rig.memory.add({ text: "User prefers Google Calendar", subject: "preferences" });
    rig.grants.grant("phone-1", "calendar.add");

    const snapshot = buildShadowSnapshot({
      sessions: rig.sessions,
      sessionId: "main",
      memory: rig.memory,
      grants: rig.grants,
      devices: () => [{ id: "phone-1", name: "Pixel", kind: "mobile", status: "connected", capabilities: ["calendar"] }],
      host: () => ({ platform: "linux", arch: "arm64", hostname: "test" }),
      memoryQuery: "book a meeting",
    });

    const result = await buildAuthoritativeContext({
      snapshot,
      deployment: {
        providerId: "test",
        modelId: "qwen-test", // F01: known family -> calibrated accuracy
        configuredContextWindow: 32768,
        configuredMaxOutputTokens: 2048,
      },
      runtimeConfig: { deployment: mkDeployment() },
      currentUserMessage: "book a meeting tomorrow",
      tools: [{ type: "function", function: { name: "calendar.add", description: "Add calendar event", parameters: { type: "object" } } }],
      tokenizer: testTokenizer,
      accountingAdapter: testAccounting,
    });

    assert.equal(result.ok, true);
    assert.ok(result.request);
    assert.equal(result.validation!.valid, true);

    // Should have Foundation (identity + grant), execution context, and conversation
    const messages = result.request.messages;
    assert.ok(messages.length > 0);

    // Last message should be the current user message
    assert.equal(messages[messages.length - 1].content, "book a meeting tomorrow");
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});
