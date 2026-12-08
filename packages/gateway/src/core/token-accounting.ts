// OI - core/token-accounting: Provider Token Accounting (A-004 Step 03).
// GPT directive: model-aware tokenizer, NOT auto-tiktoken. Estimate based on
// model characteristics. Account for chat template, tool schema, and output reserve.
// This module provides the Tokenizer interface implementation for the context compiler.

import type { Tokenizer } from "./context/types.ts";

// --- Model characteristics ---
// Different models have different tokenization characteristics.
// We estimate based on observed ratios rather than requiring exact tokenizers.

export type ModelFamily = "qwen" | "gpt" | "llama" | "mistral" | "claude" | "unknown";

export interface ModelProfile {
  family: ModelFamily;
  // Average chars per token for this model family (observed)
  charsPerToken: number;
  // Chat template overhead tokens (system prompt wrapper, role markers, etc.)
  templateOverhead: number;
  // Tool schema overhead per tool definition (approximate)
  toolSchemaOverhead: number;
  // Output reserve: tokens to keep free for the model's response
  outputReserve: number;
  // Context window size (if known)
  contextWindow?: number;
}

// Predefined profiles for known model families
const MODEL_PROFILES: Record<ModelFamily, ModelProfile> = {
  qwen: {
    family: "qwen",
    charsPerToken: 3.5, // Qwen models tend to have ~3.5 chars/token for mixed content
    templateOverhead: 50, // Qwen chat template overhead
    toolSchemaOverhead: 80, // Approximate per-tool overhead
    outputReserve: 2048, // Default output reserve
    contextWindow: 131072, // Qwen3 typical context
  },
  gpt: {
    family: "gpt",
    charsPerToken: 4.0, // GPT models ~4 chars/token
    templateOverhead: 40,
    toolSchemaOverhead: 100,
    outputReserve: 4096,
    contextWindow: 128000,
  },
  llama: {
    family: "llama",
    charsPerToken: 3.8,
    templateOverhead: 45,
    toolSchemaOverhead: 90,
    outputReserve: 2048,
    contextWindow: 128000,
  },
  mistral: {
    family: "mistral",
    charsPerToken: 3.6,
    templateOverhead: 45,
    toolSchemaOverhead: 85,
    outputReserve: 2048,
    contextWindow: 32768,
  },
  claude: {
    family: "claude",
    charsPerToken: 3.9,
    templateOverhead: 50,
    toolSchemaOverhead: 95,
    outputReserve: 4096,
    contextWindow: 200000,
  },
  unknown: {
    family: "unknown",
    charsPerToken: 4.0, // Conservative default
    templateOverhead: 50,
    toolSchemaOverhead: 100,
    outputReserve: 2048,
    contextWindow: undefined,
  },
};

// Detect model family from model id
export function detectModelFamily(modelId: string): ModelFamily {
  const lower = modelId.toLowerCase();
  if (lower.includes("qwen")) return "qwen";
  if (lower.includes("gpt") || lower.includes("chatgpt") || lower.includes("o1") || lower.includes("o3")) return "gpt";
  if (lower.includes("llama") || lower.includes("meta-llama")) return "llama";
  if (lower.includes("mistral") || lower.includes("mixtral") || lower.includes("codestral")) return "mistral";
  if (lower.includes("claude") || lower.includes("anthropic")) return "claude";
  return "unknown";
}

// Make model profiles immutable (step 04 carry-forward: "immutable model profiles").
// Prevents any consumer from mutating shared profile state at runtime.
for (const family of Object.keys(MODEL_PROFILES) as ModelFamily[]) {
  Object.freeze(MODEL_PROFILES[family]);
}
Object.freeze(MODEL_PROFILES);

// Get profile for a model id (always returns the frozen shared profile)
export function getModelProfile(modelId: string): Readonly<ModelProfile> {
  const family = detectModelFamily(modelId);
  return MODEL_PROFILES[family];
}

// --- Token estimation ---

/**
 * Estimate tokens for text content using model-specific characteristics.
 * This is an approximation, not exact tokenization.
 */
export function estimateContentTokens(text: string, profile: ModelProfile): number {
  if (!text) return 0;
  // Base estimation from character count
  const base = Math.ceil(text.length / profile.charsPerToken);
  // Add small overhead for special characters, formatting, etc.
  // (models often tokenize markdown, code blocks, etc. differently)
  const formattingOverhead = Math.ceil(text.length / 100); // ~1% overhead
  return base + formattingOverhead;
}

/**
 * Estimate tokens for a chat message array (the full conversation).
 * Accounts for role markers and message boundaries.
 */
export function estimateConversationTokens(
  messages: Array<{ role: string; content?: string; tool_calls?: unknown[] }>,
  profile: ModelProfile
): number {
  let total = 0;
  for (const msg of messages) {
    // Role marker overhead (e.g., "<|im_start|>user\n")
    total += 10; // Approximate role marker tokens
    // Content tokens
    if (msg.content) {
      total += estimateContentTokens(msg.content, profile);
    }
    // Tool calls in assistant messages
    if (msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        const tcObj = tc as { function?: { name?: string; arguments?: string } };
        total += estimateContentTokens(tcObj.function?.name ?? "", profile);
        total += estimateContentTokens(tcObj.function?.arguments ?? "", profile);
        total += 5; // Tool call structure overhead
      }
    }
  }
  return total;
}

/**
 * Estimate tokens for tool definitions.
 * Each tool schema has a fixed overhead plus description/parameter tokens.
 */
export function estimateToolTokens(
  tools: Array<{ type: string; function: { name: string; description?: string; parameters?: unknown } }>,
  profile: ModelProfile
): number {
  let total = 0;
  for (const tool of tools) {
    // Fixed overhead per tool (schema structure, type declarations)
    total += profile.toolSchemaOverhead;
    // Tool name
    total += estimateContentTokens(tool.function.name, profile);
    // Description
    if (tool.function.description) {
      total += estimateContentTokens(tool.function.description, profile);
    }
    // Parameters (JSON schema)
    if (tool.function.parameters) {
      const paramStr = JSON.stringify(tool.function.parameters);
      total += estimateContentTokens(paramStr, profile);
    }
  }
  return total;
}

/**
 * Calculate the effective context budget for a model.
 * This is the total context window minus:
 * - System prompt overhead
 * - Tool schema tokens
 * - Output reserve
 * = available for conversation + RAG context
 */
export interface ContextBudget {
  model: string;
  profile: ModelProfile;
  contextWindow: number;
  systemOverhead: number;
  toolTokens: number;
  outputReserve: number;
  availableForContext: number;
  availableForConversation: number;
}

/**
 * Shared options for budget calculation and fit validation (TOKEN-F02).
 * A single type is used by both calculateContextBudget and validateContextFit
 * so the contract cannot drift between them.
 */
export interface BudgetOptions {
  outputReserve?: number;
  contextWindowOverride?: number;
}

/**
 * Typed configuration error (TOKEN-F03). Invalid numeric configuration must
 * surface as a typed error rather than an apparently-valid budget.
 */
export class TokenAccountingConfigError extends Error {
  readonly field: string;
  readonly value: unknown;
  constructor(field: string, value: unknown, message: string) {
    super(message);
    this.name = "TokenAccountingConfigError";
    this.field = field;
    this.value = value;
  }
}

function checkFiniteNumber(value: number, field: string): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TokenAccountingConfigError(
      field,
      value,
      `${field} must be a finite number, got ${String(value)}`,
    );
  }
}

// Step 04 carry-forward: token counts must be safe integers, not arbitrary
// finite numbers. NaN, Infinity, negatives, and non-integers are all invalid.
function checkSafeInteger(value: number, field: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new TokenAccountingConfigError(
      field,
      value,
      `${field} must be a safe integer, got ${String(value)}`,
    );
  }
}

function checkPositive(value: number, field: string): void {
  checkFiniteNumber(value, field);
  if (value <= 0) {
    throw new TokenAccountingConfigError(field, value, `${field} must be > 0, got ${value}`);
  }
}

function checkNonNegative(value: number, field: string): void {
  checkFiniteNumber(value, field);
  if (value < 0) {
    throw new TokenAccountingConfigError(field, value, `${field} must be >= 0, got ${value}`);
  }
}

// Non-negative safe integer: for token counts and reserves.
function checkNonNegativeSafeInteger(value: number, field: string): void {
  checkSafeInteger(value, field);
  if (value < 0) {
    throw new TokenAccountingConfigError(field, value, `${field} must be >= 0, got ${value}`);
  }
}

// Positive safe integer: for context windows.
function checkPositiveSafeInteger(value: number, field: string): void {
  checkSafeInteger(value, field);
  if (value <= 0) {
    throw new TokenAccountingConfigError(field, value, `${field} must be > 0, got ${value}`);
  }
}

export function calculateContextBudget(
  modelId: string,
  systemPrompt: string,
  tools: Array<{ type: string; function: { name: string; description?: string; parameters?: unknown } }>,
  options?: BudgetOptions
): ContextBudget {
  const profile = getModelProfile(modelId);
  const contextWindow = options?.contextWindowOverride ?? profile.contextWindow ?? 32768;
  const outputReserve = options?.outputReserve ?? profile.outputReserve;

  // TOKEN-F03 + step 04 carry-forward: validate numeric configuration with
  // safe-integer requirements before producing a budget.
  checkPositiveSafeInteger(contextWindow, "contextWindow");
  checkNonNegativeSafeInteger(outputReserve, "outputReserve");
  if (outputReserve >= contextWindow) {
    throw new TokenAccountingConfigError(
      "outputReserve",
      outputReserve,
      `outputReserve (${outputReserve}) must be less than contextWindow (${contextWindow})`,
    );
  }

  const systemOverhead = estimateContentTokens(systemPrompt, profile) + profile.templateOverhead;
  const toolTokens = estimateToolTokens(tools, profile);

  const availableForContext = contextWindow - systemOverhead - toolTokens - outputReserve;
  // Reserve ~30% for conversation history
  const availableForConversation = Math.floor(availableForContext * 0.7);

  return {
    model: modelId,
    profile,
    contextWindow,
    systemOverhead,
    toolTokens,
    outputReserve,
    availableForContext: Math.max(0, availableForContext),
    availableForConversation: Math.max(0, availableForConversation),
  };
}

/**
 * Create a Tokenizer instance bound to a specific model profile.
 * This implements the Tokenizer interface from context/types.ts.
 */
export function createModelTokenizer(modelId: string): Tokenizer {
  const profile = getModelProfile(modelId);
  return {
    estimate(text: string): number {
      return estimateContentTokens(text, profile);
    },
  };
}

// --- F01 (ACTIVE-F01): derive accounting accuracy from the ACTUAL mechanism ---
// The deployed accounting mechanism is createModelTokenizer: a model-family
// calibrated char-ratio estimator (MODEL_PROFILES above carry observed
// per-family ratios). It is NEVER an exact tokenizer, so accountingAccuracy
// can never be "exact" here. For a KNOWN model family the estimator uses a
// calibrated profile, so the honest accuracy is "calibrated". For an UNKNOWN
// family it falls back to a conservative default ratio that has not been
// observed/calibrated, so the honest accuracy is "estimated" — and the OI
// authoritative path must then fail closed (isDeploymentActiveReady rejects
// "estimated"). This derivation is the single source of truth the OI path
// uses; callers must NOT hardcode hasExactTokenizer/isCalibrated flags.
export interface DeployedAccounting {
  /** The honest accounting accuracy of the deployed tokenizer. */
  readonly accuracy: "exact" | "calibrated" | "estimated";
  /** Whether an exact tokenizer exists for this deployment (always false here). */
  readonly hasExactTokenizer: boolean;
  /** Whether the estimator is calibrated for this model family. */
  readonly isCalibrated: boolean;
}

export function getDeployedAccounting(modelId: string): DeployedAccounting {
  const family = detectModelFamily(modelId);
  // The deployed tokenizer is the family estimator; never exact.
  const hasExactTokenizer = false;
  // F01 (ACTIVE-F01): a KNOWN model family is NOT calibration. The estimator
  // has never been compared against actual provider token counts, so its
  // honest accuracy is "estimated" regardless of family. It would only be
  // "calibrated" after a real calibration run records observed counts.
  const isCalibrated = false;
  const accuracy = hasExactTokenizer ? "exact" : (isCalibrated ? "calibrated" : "estimated");
  return Object.freeze({ accuracy, hasExactTokenizer, isCalibrated });
}

// ============================================================================
// F01 (ACTIVE-F01): AccountingAdapter — accuracy bound to the ACTUAL
// accounting implementation, not a model-family heuristic.
// ============================================================================
//
// GPT: "Known model family is NOT calibration; bind accuracy to actual
// accounting adapter; inject deterministic fake accounting for tests."
//
// The accuracy of token accounting is a property of the ADAPTER that does the
// counting, and the adapter is injectable. The default deployed adapter is the
// model-family char-ratio estimator, whose honest accuracy is "estimated"
// (never calibrated against provider counts). Tests (and verified deployments)
// inject a deterministic adapter that declares its accuracy, so the OI gate can
// be exercised deterministically.

export interface AccountingAdapter {
  /** Stable identifier of the accounting mechanism. */
  readonly id: string;
  /** The honest accuracy of THIS adapter's counting. */
  readonly accuracy: "exact" | "calibrated" | "estimated";
  /** Estimate the token count of a text. */
  estimate(text: string): number;
}

/**
 * The default deployed accounting adapter: a model-family char-ratio estimator.
 * A known family is NOT calibration — the estimator has never been verified
 * against actual provider token counts — so its honest accuracy is "estimated".
 */
export function createModelAccountingAdapter(modelId: string): AccountingAdapter {
  const profile = getModelProfile(modelId);
  return Object.freeze({
    id: "model-family-estimator",
    accuracy: "estimated" as const,
    estimate: (text: string) => estimateContentTokens(text, profile),
  });
}

/**
 * Deterministic fake accounting adapter for tests (and for verified deployments
 * that have run a real calibration). Declares the given accuracy and uses a
 * trivial deterministic estimator, so the OI gate behaves predictably.
 */
export function createDeterministicAccountingAdapter(
  accuracy: "exact" | "calibrated" | "estimated",
  id: string = "deterministic-accounting",
): AccountingAdapter {
  return Object.freeze({
    id,
    accuracy,
    estimate: (text: string) => Math.ceil(text.length / 4),
  });
}

/**
 * Validate that a proposed context fits within the model's budget.
 * Returns detailed breakdown for debugging.
 */
export function validateContextFit(
  modelId: string,
  systemPrompt: string,
  tools: Array<{ type: string; function: { name: string; description?: string; parameters?: unknown } }>,
  ragContextTokens: number,
  conversationTokens: number,
  options?: BudgetOptions
): {
  fits: boolean;
  budget: ContextBudget;
  totalUsed: number;
  overflow: number;
  recommendation: string;
} {
  // TOKEN-F03 + step 04 carry-forward: validate caller-supplied token counts
  // with safe-integer requirements before budgeting.
  checkNonNegativeSafeInteger(ragContextTokens, "ragContextTokens");
  checkNonNegativeSafeInteger(conversationTokens, "conversationTokens");

  const budget = calculateContextBudget(modelId, systemPrompt, tools, options);
  const totalUsed = budget.systemOverhead + budget.toolTokens + ragContextTokens + conversationTokens;
  // TOKEN-F01: the fit check must account for the output reserve — input that
  // leaves no room for generation is an overflow, not a fit.
  const overflow = Math.max(0, totalUsed + budget.outputReserve - budget.contextWindow);

  let recommendation = "";
  if (overflow > 0) {
    if (ragContextTokens > budget.availableForContext * 0.5) {
      recommendation = "Reduce RAG context: too many or too large atoms selected";
    } else if (conversationTokens > budget.availableForConversation) {
      recommendation = "Reduce conversation history: summarize or drop older turns";
    } else {
      recommendation = "Reduce output reserve or use a model with larger context";
    }
  } else if (totalUsed > budget.contextWindow * 0.9) {
    recommendation = "Context is near capacity: consider pruning optional atoms";
  } else {
    recommendation = "Context fits comfortably";
  }

  return {
    fits: overflow === 0,
    budget,
    totalUsed,
    overflow,
    recommendation,
  };
}

// --- Per-deployment tokenizer cache (step 04) ---
// GPT (step 03 answer Q1): "tokenizer_cache allowed per deployment".
// The tokenizer is selected by the ACTUAL model used in the request, not the
// gateway default. Cache avoids re-deriving the profile+estimator per request.

export interface TokenizerCache {
  /** Get (or create) the tokenizer for a model id. Cacheable per deployment. */
  get(modelId: string): Tokenizer;
  /** Number of cached entries (diagnostics). */
  size(): number;
  /** Clear the cache (e.g., when deployment profile changes). */
  clear(): void;
}

export function createTokenizerCache(): TokenizerCache {
  const cache = new Map<string, Tokenizer>();
  return {
    get(modelId: string): Tokenizer {
      let tok = cache.get(modelId);
      if (!tok) {
        tok = createModelTokenizer(modelId);
        cache.set(modelId, tok);
      }
      return tok;
    },
    size(): number {
      return cache.size;
    },
    clear(): void {
      cache.clear();
    },
  };
}
