// OI - test/token-accounting: Tests for A-004 Step 03 Provider Token Accounting.
// Verifies model-aware tokenizer, chat template, tool schema, and output reserve.

import { describe, it } from "node:test";
import assert from "node:assert";
import {
  detectModelFamily,
  getModelProfile,
  estimateContentTokens,
  estimateConversationTokens,
  estimateToolTokens,
  calculateContextBudget,
  createModelTokenizer,
  validateContextFit,
  TokenAccountingConfigError,
} from "../src/core/token-accounting.ts";

describe("TOKEN-01: Model family detection", () => {
  it("detects Qwen models", () => {
    assert.strictEqual(detectModelFamily("qwen4-35b-a3b"), "qwen");
    assert.strictEqual(detectModelFamily("qwen3.8-flash-next-a5b"), "qwen");
    assert.strictEqual(detectModelFamily("Qwen2.5-72B"), "qwen");
  });

  it("detects LLM token profiles", () => {
    assert.strictEqual(detectModelFamily("gpt-4o"), "gpt");
    assert.strictEqual(detectModelFamily("chatgpt-4o-latest"), "gpt");
    assert.strictEqual(detectModelFamily("o1-preview"), "gpt");
  });

  it("detects Llama models", () => {
    assert.strictEqual(detectModelFamily("llama-3.1-70b"), "llama");
    assert.strictEqual(detectModelFamily("meta-llama/Llama-3.3-70B"), "llama");
  });

  it("detects Mistral models", () => {
    assert.strictEqual(detectModelFamily("mistral-large"), "mistral");
    assert.strictEqual(detectModelFamily("mixtral-8x7b"), "mistral");
  });

  it("detects Claude models", () => {
    assert.strictEqual(detectModelFamily("claude-3.5-sonnet"), "claude");
    assert.strictEqual(detectModelFamily("anthropic/claude-3-opus"), "claude");
  });

  it("falls back to unknown", () => {
    assert.strictEqual(detectModelFamily("some-random-model"), "unknown");
    assert.strictEqual(detectModelFamily(""), "unknown");
  });
});

describe("TOKEN-02: Model profiles", () => {
  it("returns correct profile for known models", () => {
    const qwenProfile = getModelProfile("qwen4-35b");
    assert.strictEqual(qwenProfile.family, "qwen");
    assert.ok(qwenProfile.charsPerToken > 0);
    assert.ok(qwenProfile.contextWindow! > 0);

    const gptProfile = getModelProfile("gpt-4o");
    assert.strictEqual(gptProfile.family, "gpt");
  });

  it("returns unknown profile for unknown models", () => {
    const profile = getModelProfile("unknown-model");
    assert.strictEqual(profile.family, "unknown");
    assert.strictEqual(profile.charsPerToken, 4.0);
  });
});

describe("TOKEN-03: Content token estimation", () => {
  it("estimates tokens for simple text", () => {
    const profile = getModelProfile("qwen4-35b");
    const text = "Hello, world! This is a test.";
    const tokens = estimateContentTokens(text, profile);
    assert.ok(tokens > 0);
    assert.ok(tokens < text.length);
  });

  it("returns 0 for empty text", () => {
    const profile = getModelProfile("qwen4-35b");
    assert.strictEqual(estimateContentTokens("", profile), 0);
  });

  it("estimates longer text proportionally", () => {
    const profile = getModelProfile("qwen4-35b");
    const short = "Hello";
    const long = "Hello, world! ".repeat(100);
    const shortTokens = estimateContentTokens(short, profile);
    const longTokens = estimateContentTokens(long, profile);
    assert.ok(longTokens > shortTokens);
  });
});

describe("TOKEN-04: Conversation token estimation", () => {
  it("estimates tokens for message array", () => {
    const profile = getModelProfile("qwen4-35b");
    const messages = [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi there! How can I help you?" },
    ];
    const tokens = estimateConversationTokens(messages, profile);
    assert.ok(tokens > 0);
  });

  it("accounts for role markers", () => {
    const profile = getModelProfile("qwen4-35b");
    const messages = [{ role: "user", content: "Test" }];
    const tokens = estimateConversationTokens(messages, profile);
    assert.ok(tokens > estimateContentTokens("Test", profile));
  });

  it("handles tool calls in messages", () => {
    const profile = getModelProfile("qwen4-35b");
    const messages = [
      {
        role: "assistant",
        tool_calls: [
          {
            function: {
              name: "exec",
              arguments: '{"command":"ls -la"}',
            },
          },
        ],
      },
    ];
    const tokens = estimateConversationTokens(messages, profile);
    assert.ok(tokens > 0);
  });
});

describe("TOKEN-05: Tool schema token estimation", () => {
  it("estimates tokens for tool definitions", () => {
    const profile = getModelProfile("qwen4-35b");
    const tools = [
      {
        type: "function",
        function: {
          name: "exec",
          description: "Execute a shell command",
          parameters: {
            type: "object",
            properties: {
              command: { type: "string" },
            },
          },
        },
      },
    ];
    const tokens = estimateToolTokens(tools, profile);
    assert.ok(tokens > 0);
    assert.ok(tokens >= profile.toolSchemaOverhead);
  });

  it("returns 0 for empty tools array", () => {
    const profile = getModelProfile("qwen4-35b");
    assert.strictEqual(estimateToolTokens([], profile), 0);
  });

  it("accounts for multiple tools", () => {
    const profile = getModelProfile("qwen4-35b");
    const tools = [
      { type: "function", function: { name: "tool1", description: "First" } },
      { type: "function", function: { name: "tool2", description: "Second" } },
    ];
    const tokens = estimateToolTokens(tools, profile);
    assert.ok(tokens >= 2 * profile.toolSchemaOverhead);
  });
});

describe("TOKEN-06: Context budget calculation", () => {
  it("calculates budget for Qwen model", () => {
    const budget = calculateContextBudget("qwen4-35b", "You are a helpful assistant.", []);
    assert.ok(budget.contextWindow > 0);
    assert.ok(budget.availableForContext > 0);
    assert.ok(budget.outputReserve > 0);
    assert.strictEqual(budget.model, "qwen4-35b");
  });

  it("accounts for tool tokens in budget", () => {
    const tools = [
      { type: "function", function: { name: "exec", description: "Run command" } },
    ];
    const budget = calculateContextBudget("qwen4-35b", "System prompt", tools);
    assert.ok(budget.toolTokens > 0);
  });

  it("respects output reserve", () => {
    const budget = calculateContextBudget("qwen4-35b", "System", [], { outputReserve: 4096 });
    assert.strictEqual(budget.outputReserve, 4096);
  });

  it("allows context window override", () => {
    const budget = calculateContextBudget("qwen4-35b", "System", [], { contextWindowOverride: 8192 });
    assert.strictEqual(budget.contextWindow, 8192);
  });
});

describe("TOKEN-07: Model tokenizer creation", () => {
  it("creates tokenizer for Qwen model", () => {
    const tokenizer = createModelTokenizer("qwen4-35b");
    const tokens = tokenizer.estimate("Hello, world!");
    assert.ok(tokens > 0);
  });

  it("tokenizer is consistent for same input", () => {
    const tokenizer = createModelTokenizer("qwen4-35b");
    const text = "Test text";
    const tokens1 = tokenizer.estimate(text);
    const tokens2 = tokenizer.estimate(text);
    assert.strictEqual(tokens1, tokens2);
  });

  it("different models produce different estimates", () => {
    const qwenTokenizer = createModelTokenizer("qwen4-35b");
    const gptTokenizer = createModelTokenizer("gpt-4o");
    const text = "This is a test sentence.";
    const qwenTokens = qwenTokenizer.estimate(text);
    const gptTokens = gptTokenizer.estimate(text);
    assert.notStrictEqual(qwenTokens, gptTokens);
  });
});

describe("TOKEN-08: Context fit validation", () => {
  it("validates that small context fits", () => {
    const result = validateContextFit(
      "qwen4-35b",
      "System prompt",
      [],
      100,
      500,
    );
    assert.ok(result.fits);
    assert.strictEqual(result.overflow, 0);
    assert.ok(result.recommendation.includes("fits comfortably"));
  });

  it("detects overflow when context too large", () => {
    // Use Mistral (32768 context) with values that definitely exceed it
    const result = validateContextFit(
      "mistral-large",
      "System prompt",
      [],
      30000,
      30000,
    );
    assert.ok(!result.fits);
    assert.ok(result.overflow > 0);
    assert.ok(result.recommendation.length > 0);
  });

  it("provides recommendation for RAG overflow", () => {
    // Use a small context window override to force RAG overflow
    const result = validateContextFit(
      "mistral-large",
      "System",
      [],
      25000,
      1000,
      { contextWindowOverride: 20000 },
    );
    assert.ok(!result.fits);
    assert.ok(result.recommendation.includes("RAG"));
  });

  it("warns when near capacity", () => {
    const budget = calculateContextBudget("qwen4-35b", "System", []);
    const nearCapacity = Math.floor(budget.contextWindow * 0.85);
    const result = validateContextFit(
      "qwen4-35b",
      "System",
      [],
      Math.floor(nearCapacity * 0.5),
      Math.floor(nearCapacity * 0.5),
    );
    assert.ok(result.recommendation.length > 0);
  });
});

// --- P0 fixes from REV-A-004-STEP-03 ---

describe("TOKEN-F01: output reserve accounted in final fit validation", () => {
  it("detects overflow that the old formula missed (simulation: 32K window, input near limit, 4096 reserve)", () => {
    // Mistral has a 32768 context window. Input near the limit plus a 4096
    // output reserve must be reported as OVERFLOW, not FIT.
    // The reserve-aware overflow must equal totalUsed + outputReserve - contextWindow.
    const rag = 31000;
    const conversation = 350;
    const result = validateContextFit(
      "mistral-large",
      "System",
      [],
      rag,
      conversation,
      { outputReserve: 4096 },
    );
    assert.ok(!result.fits, "context occupying the output reserve must NOT fit");
    assert.ok(result.overflow > 0, "overflow must be positive");
    // The overflow must account for the output reserve:
    const expectedOverflow = Math.max(
      0,
      result.totalUsed + result.budget.outputReserve - result.budget.contextWindow,
    );
    assert.strictEqual(result.overflow, expectedOverflow);
    // And it must equal exactly (totalUsed + reserve) - window:
    assert.strictEqual(
      result.overflow,
      result.totalUsed + 4096 - result.budget.contextWindow,
    );
  });

  it("old buggy formula would have reported FIT for the same input", () => {
    // Sanity: totalUsed alone is below the 32768 window, so a formula
    // that ignores the reserve would wrongly say FIT. This proves the fix bites.
    const result = validateContextFit(
      "mistral-large",
      "System",
      [],
      31000,
      350,
      { outputReserve: 4096 },
    );
    // totalUsed without reserve is under the window (old buggy formula → FIT):
    const totalUsedWithoutReserve = result.totalUsed;
    assert.ok(totalUsedWithoutReserve < result.budget.contextWindow);
    // yet the reserve-aware overflow is positive:
    assert.ok(result.overflow > 0);
  });

  it("respects outputReserve in the fit computation across models", () => {
    // For any model, overflow must be totalUsed + outputReserve - contextWindow.
    const cases: Array<{ model: string; rag: number; conv: number }> = [
      { model: "qwen4-35b", rag: 1000, conv: 500 },
      { model: "gpt-4o", rag: 5000, conv: 2000 },
      { model: "mistral-large", rag: 20000, conv: 5000 },
    ];
    for (const c of cases) {
      const result = validateContextFit(c.model, "System", [], c.rag, c.conv);
      const expected = Math.max(
        0,
        result.totalUsed + result.budget.outputReserve - result.budget.contextWindow,
      );
      assert.strictEqual(result.overflow, expected, `model ${c.model} overflow mismatch`);
      assert.strictEqual(result.fits, result.overflow === 0);
    }
  });
});

describe("TOKEN-F02: contextWindowOverride exposed in the shared contract", () => {
  it("validateContextFit accepts contextWindowOverride via BudgetOptions", () => {
    // The type must expose contextWindowOverride (single shared BudgetOptions type).
    const result = validateContextFit(
      "qwen4-35b",
      "System",
      [],
      100,
      100,
      { contextWindowOverride: 8192, outputReserve: 1024 },
    );
    assert.strictEqual(result.budget.contextWindow, 8192);
    assert.strictEqual(result.budget.outputReserve, 1024);
    assert.ok(result.fits);
  });

  it("calculateContextBudget and validateContextFit share the same options type", () => {
    // Both accept the same shape; verify override works through both entry points.
    const budget = calculateContextBudget("qwen4-35b", "System", [], { contextWindowOverride: 4096 });
    assert.strictEqual(budget.contextWindow, 4096);
    const fit = validateContextFit("qwen4-35b", "System", [], 10, 10, { contextWindowOverride: 4096 });
    assert.strictEqual(fit.budget.contextWindow, 4096);
  });
});

describe("TOKEN-F03: invalid numeric configuration produces typed errors", () => {
  it("rejects NaN contextWindowOverride", () => {
    assert.throws(
      () => calculateContextBudget("qwen4-35b", "System", [], { contextWindowOverride: NaN }),
      (err: unknown) => err instanceof TokenAccountingConfigError && err.field === "contextWindow",
    );
  });

  it("rejects Infinity contextWindowOverride", () => {
    assert.throws(
      () => calculateContextBudget("qwen4-35b", "System", [], { contextWindowOverride: Infinity }),
      TokenAccountingConfigError,
    );
  });

  it("rejects zero contextWindow", () => {
    assert.throws(
      () => calculateContextBudget("qwen4-35b", "System", [], { contextWindowOverride: 0 }),
      (err: unknown) => err instanceof TokenAccountingConfigError && err.field === "contextWindow",
    );
  });

  it("rejects negative contextWindow", () => {
    assert.throws(
      () => calculateContextBudget("qwen4-35b", "System", [], { contextWindowOverride: -100 }),
      TokenAccountingConfigError,
    );
  });

  it("rejects negative outputReserve", () => {
    assert.throws(
      () => calculateContextBudget("qwen4-35b", "System", [], { outputReserve: -1 }),
      (err: unknown) => err instanceof TokenAccountingConfigError && err.field === "outputReserve",
    );
  });

  it("rejects outputReserve >= contextWindow", () => {
    assert.throws(
      () => calculateContextBudget("qwen4-35b", "System", [], { contextWindowOverride: 4096, outputReserve: 4096 }),
      (err: unknown) => err instanceof TokenAccountingConfigError && err.field === "outputReserve",
    );
  });

  it("rejects negative ragContextTokens in validateContextFit", () => {
    assert.throws(
      () => validateContextFit("qwen4-35b", "System", [], -5, 100),
      (err: unknown) => err instanceof TokenAccountingConfigError && err.field === "ragContextTokens",
    );
  });

  it("rejects negative conversationTokens in validateContextFit", () => {
    assert.throws(
      () => validateContextFit("qwen4-35b", "System", [], 100, -5),
      (err: unknown) => err instanceof TokenAccountingConfigError && err.field === "conversationTokens",
    );
  });

  it("rejects NaN conversationTokens", () => {
    assert.throws(
      () => validateContextFit("qwen4-35b", "System", [], 100, NaN),
      TokenAccountingConfigError,
    );
  });
});
