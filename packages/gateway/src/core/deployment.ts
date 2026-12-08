// OI — A-004 Step 04: DeploymentProfile + Runtime Configuration Resolution
// GPT directive: "ModelProfile descrive le caratteristiche generali del modello.
// DeploymentProfile descrive le condizioni operative effettive."
//
// Un limite del deployment verificato non rende automaticamente esatto il tokenizer:
// sono due proprietà indipendenti (limitSource vs accountingAccuracy).

import type { ModelProfile } from "./token-accounting.ts";
import { getModelProfile } from "./token-accounting.ts";

// ============================================================================
// DeploymentProfile — operative conditions for a specific deployment
// ============================================================================

/**
 * GPT contract (step 04):
 * interface DeploymentProfile {
 *   readonly providerId: string;
 *   readonly modelId: string;
 *   readonly contextWindow: number;
 *   readonly maxOutputTokens?: number;
 *   readonly limitSource: "provider" | "configured" | "assumed";
 *   readonly accountingAccuracy: "exact" | "calibrated" | "estimated";
 * }
 *
 * ModelProfile = general model characteristics.
 * DeploymentProfile = actual operational conditions.
 * Same model can be served by different deployments with different limits.
 */
export interface DeploymentProfile {
  readonly providerId: string;
  readonly modelId: string;
  readonly contextWindow: number;
  readonly maxOutputTokens?: number;
  readonly limitSource: "provider" | "configured" | "assumed";
  readonly accountingAccuracy: "exact" | "calibrated" | "estimated";
}

/**
 * GPT example: same Qwen4 35B model, three deployments:
 * - DGX Spark: 1,048,576 context window
 * - Workstation: 32,768 context window
 * - Remote provider: 131,072 context window
 *
 * Each deployment has its own limits, chat template, and generation limits.
 */

// ============================================================================
// Deployment resolution — from provider config + model entry
// ============================================================================

export interface ResolveDeploymentOptions {
  providerId: string;
  modelId: string;
  /** Provider-reported context window (if available from /models or config). */
  providerContextWindow?: number;
  /** Provider-reported max output tokens (if available). */
  providerMaxOutputTokens?: number;
  /** Explicitly configured override (operator-set). */
  configuredContextWindow?: number;
  /** Explicitly configured max output (operator-set). */
  configuredMaxOutputTokens?: number;
  /** Whether the tokenizer is exact for this deployment (tokenizer + chat template match). */
  hasExactTokenizer?: boolean;
  /** Whether the tokenizer is calibrated (estimation compared with actual provider counts). */
  isCalibrated?: boolean;
}

/**
 * Resolve a DeploymentProfile from provider configuration.
 *
 * Precedence (GPT): configured > provider > assumed.
 * - "configured": operator explicitly set the limit (highest trust)
 * - "provider": limit came from the provider (e.g., /models endpoint)
 * - "assumed": fallback to model family defaults (lowest trust)
 *
 * In ACTIVE mode (step 04+), "assumed" limits are NOT acceptable as guarantees.
 * GPT: "In modalità autorevole richiederei un limite del deployment verificato
 * oppure esplicitamente configurato."
 */
export function resolveDeployment(opts: ResolveDeploymentOptions): DeploymentProfile {
  const modelProfile = getModelProfile(opts.modelId);

  // Determine contextWindow with precedence: configured > provider > assumed.
  // F06 (ACTIVE-F06): operator configuration can RESTRICT the operational
  // limit, but can never RAISE it beyond a known provider limit. Raising
  // beyond a known limit requires a new deployment verification, not a
  // config override. When config > provider, the provider limit wins and
  // the binding source is reported honestly as "provider".
  let contextWindow: number;
  let limitSource: "provider" | "configured" | "assumed";

  if (opts.configuredContextWindow !== undefined) {
    if (opts.providerContextWindow !== undefined && opts.configuredContextWindow > opts.providerContextWindow) {
      // Config attempted to raise beyond the known provider limit -> capped.
      contextWindow = opts.providerContextWindow;
      limitSource = "provider";
    } else {
      contextWindow = opts.configuredContextWindow;
      limitSource = "configured";
    }
  } else if (opts.providerContextWindow !== undefined) {
    contextWindow = opts.providerContextWindow;
    limitSource = "provider";
  } else {
    // Fallback to model family default
    contextWindow = modelProfile.contextWindow ?? 32768;
    limitSource = "assumed";
  }

  // Determine maxOutputTokens. F06: same capping rule — configured output
  // can restrict, never raise beyond a known provider output limit.
  let maxOutputTokens = opts.configuredMaxOutputTokens ?? opts.providerMaxOutputTokens ?? modelProfile.outputReserve;
  if (opts.configuredMaxOutputTokens !== undefined && opts.providerMaxOutputTokens !== undefined && opts.configuredMaxOutputTokens > opts.providerMaxOutputTokens) {
    maxOutputTokens = opts.providerMaxOutputTokens;
  }

  // Determine accountingAccuracy (independent of limitSource)
  let accountingAccuracy: "exact" | "calibrated" | "estimated";
  if (opts.hasExactTokenizer) {
    accountingAccuracy = "exact";
  } else if (opts.isCalibrated) {
    accountingAccuracy = "calibrated";
  } else {
    accountingAccuracy = "estimated";
  }

  return Object.freeze({
    providerId: opts.providerId,
    modelId: opts.modelId,
    contextWindow,
    maxOutputTokens,
    limitSource,
    accountingAccuracy,
  });
}

/**
 * Check if a deployment is suitable for ACTIVE mode.
 * GPT: "In modalità autorevole richiederei un limite del deployment verificato
 * oppure esplicitamente configurato."
 *
 * Returns true if:
 * - limitSource is "configured" or "provider" (NOT "assumed")
 * - accountingAccuracy is "exact" or "calibrated" (NOT "estimated")
 */
export function isDeploymentActiveReady(deployment: DeploymentProfile): boolean {
  const limitOk = deployment.limitSource === "configured" || deployment.limitSource === "provider";
  const accuracyOk = deployment.accountingAccuracy === "exact" || deployment.accountingAccuracy === "calibrated";
  return limitOk && accuracyOk;
}

// ============================================================================
// Runtime Configuration Resolution (GPT diagram)
// ============================================================================

/**
 * GPT: "Il Token Accounting deve ricevere i valori già risolti.
 *  Non deve sapere da quale sessione o missione provengano."
 *
 * Precedence (GPT): Mission/Run > Session > Provider+Model > Family defaults
 * Limits effective del provider prevalgono comunque su tutte le preferenze.
 *
 * This function resolves the hierarchy into a single ResolvedBudgetOptions
 * that the token accounting module consumes.
 */
export interface ResolvedBudgetOptions {
  readonly outputReserve: number;
  readonly contextWindow: number;
}

export interface RuntimeConfigResolutionInput {
  /** Deployment profile (from resolveDeployment). */
  deployment: DeploymentProfile;
  /** Mission/Run-specific override (highest precedence). */
  missionOutputReserve?: number;
  /** Session-preferred override. */
  sessionOutputReserve?: number;
  /** Provider+Model configuration override. */
  providerOutputReserve?: number;
  /** Model family default (lowest precedence). */
  familyOutputReserve?: number;
}

/**
 * Resolve the output reserve precedence hierarchy.
 * Provider limits (deployment.maxOutputTokens) override ALL preferences.
 *
 * Precedence: mission > session > provider_model > family
 * But: deployment.maxOutputTokens (provider limit) caps everything.
 */
export function resolveRuntimeConfig(input: RuntimeConfigResolutionInput): ResolvedBudgetOptions {
  const { deployment } = input;

  // Determine outputReserve with precedence
  let outputReserve: number;
  if (input.missionOutputReserve !== undefined) {
    outputReserve = input.missionOutputReserve;
  } else if (input.sessionOutputReserve !== undefined) {
    outputReserve = input.sessionOutputReserve;
  } else if (input.providerOutputReserve !== undefined) {
    outputReserve = input.providerOutputReserve;
  } else if (input.familyOutputReserve !== undefined) {
    outputReserve = input.familyOutputReserve;
  } else {
    // Fallback to deployment maxOutputTokens or model profile default
    outputReserve = deployment.maxOutputTokens ?? 2048;
  }

  // Provider limit caps the reserve
  if (deployment.maxOutputTokens !== undefined && outputReserve > deployment.maxOutputTokens) {
    outputReserve = deployment.maxOutputTokens;
  }

  return Object.freeze({
    outputReserve,
    contextWindow: deployment.contextWindow,
  });
}
