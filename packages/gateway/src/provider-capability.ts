// WC04 — Provider discovery and capability verification (ALPHA-WC04).
//
// Discovers model providers and verifies that a chosen model can actually back
// the agentic configuration wizard. Reuses the EXISTING context-budget
// infrastructure (core/token-accounting.ts: getModelProfile / detectModelFamily)
// and the existing OpenAI-compatible probe (models.ts: fetchProviderModels) via
// a seam — it never re-implements them and adds no dependency.
//
// Fail-closed contract (REV-G-001-83 §5/§6):
//  - An unknown model family has NO verifiable context window => the model is
//    marked NOT available (mirrors token-accounting's "the OI authoritative
//    path must then fail closed" for estimated accounting).
//  - A context window below the minimum (< 8K) => NOT available.
//  - An absent discovery seam => unreachable (never optimistically reachable).
//  - A malformed or throwing probe => fail-closed unreachable.
//  - Host RAM is an honest SIGNAL with explicit caveats (it does not measure
//    VRAM / unified memory / quantization / KV format / provider concurrency /
//    remote endpoints — those belong to Alpha 2), never a hard gate on its own.
//
// Authority ceiling: discovery and verification are READ-ONLY. This module
// never installs, configures, elevates or grants anything; it only reports
// what is reachable and what is verifiable. Secrets (apiKey) are never echoed
// into results or errors.

import { getModelProfile, detectModelFamily } from "./core/token-accounting.ts";
import type { CapabilityRuntimeInput } from "./capability-registry.ts";

/** Module version (independent of the bootstrap/session state versions). */
export const WC04_VERSION = 1;

/** Provider kinds, mirroring the WC02 model-connect choices. */
export type ProviderKind = "local" | "server" | "cloud";

/** KV-cache budget tiers (REV-G-001-83 §5). "unknown" = not classifiable
 *  (fail-closed: no verifiable context window). */
export type KvCacheTier = "reduced" | "minimum" | "recommended" | "extended" | "unknown";

/** What to probe. `apiKey` is consumed by the seam but NEVER echoed back. */
export interface ProviderProbeInput {
  kind: ProviderKind;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

/** Probe outcome (fail-closed shape). `models` is empty when unreachable. */
export interface ProviderProbeResult {
  reachable: boolean;
  models: string[];
  error?: string; // user-facing reason; secrets sanitized out
}

/** Discovery seam. ABSENT => fail-closed unreachable. PRESENT => probe. */
export type ProviderProbe = (
  input: ProviderProbeInput,
) => Promise<ProviderProbeResult> | ProviderProbeResult;

/** Host memory signal, injected for testability (not a direct os call here).
 *  Bytes. Absent fields => memory tier "unknown". */
export interface MemorySignal {
  totalMem?: number;
  freeMem?: number;
}

/** Verification outcome for one model. */
export interface CapabilityVerification {
  modelId: string;
  family: string;
  contextWindow: number | undefined;
  kvTier: KvCacheTier;
  memoryTier: "sufficient" | "tight" | "unknown";
  memoryCaveats: string[]; // honest limitations (Italian, user-facing)
  available: boolean; // fail-closed: can this model back the wizard?
  reason?: string; // why NOT available (Italian, user-facing, no secrets)
  suggestion?: string; // user-facing next step (Italian)
}

/** KV-cache thresholds (REV-G-001-83 §5): 8K minimum, 16K recommended, 32K+ extended. */
export const KV_MIN_TOKENS = 8192;
export const KV_RECOMMENDED_TOKENS = 16384;
export const KV_EXTENDED_TOKENS = 32768;

/** Classify a context window into a KV-cache tier (REV-G-001-83 §5).
 *  Fail-closed: an undefined or non-positive window is "unknown" — it is never
 *  optimistically classified into a usable tier. */
export function classifyKvTier(contextWindow: number | undefined): KvCacheTier {
  if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return "unknown";
  }
  if (contextWindow >= KV_EXTENDED_TOKENS) return "extended";
  if (contextWindow >= KV_RECOMMENDED_TOKENS) return "recommended";
  if (contextWindow >= KV_MIN_TOKENS) return "minimum";
  return "reduced";
}

// Honest caveats about the host-memory signal (§5): system RAM alone cannot
// certify an agentic model. These strings are user-facing (Italian) and stable.
const MEMORY_CAVEATS: readonly string[] = [
  "Stima basata sulla RAM di sistema: non misura VRAM/memoria unificata, quantizzazione, formato KV, concorrenza del provider né endpoint remoti (catalogo hardware completo rinviato ad Alpha 2).",
];

/** Verify whether a model can back the agentic configuration wizard.
 *  Pure and deterministic; reuses the token-accounting model profile.
 *  Fail-closed on an unknown family (no verifiable context window) or a window
 *  below the configured minimum. The host-memory reading is an honest signal
 *  with caveats, never a hard gate on its own. */
export function verifyModelCapability(
  modelId: string,
  memory: MemorySignal = {},
  options: { minContextTokens?: number } = {},
): CapabilityVerification {
  const family = detectModelFamily(modelId);
  const profile = getModelProfile(modelId);
  const contextWindow = profile.contextWindow;
  const kvTier = classifyKvTier(contextWindow);
  const minContext =
    typeof options.minContextTokens === "number" && options.minContextTokens > 0
      ? options.minContextTokens
      : KV_MIN_TOKENS;

  let available = true;
  let reason: string | undefined;
  let suggestion: string | undefined;

  // Fail-closed: an unknown family has no verifiable context window.
  if (family === "unknown" || contextWindow === undefined) {
    available = false;
    reason =
      "Famiglia del modello non riconosciuta: la finestra di contesto non è verificabile, quindi la configurazione si ferma qui.";
    suggestion =
      "Scegli un modello di una famiglia che il sistema riconosce, oppure indica una finestra di contesto verificabile.";
  } else if (contextWindow < minContext) {
    available = false;
    reason = `Finestra di contesto insufficiente (${contextWindow} < ${minContext} token): il modello non regge la configurazione agentica.`;
    suggestion = `Scegli un modello con finestra di contesto di almeno ${minContext} token.`;
  }

  // Host-memory tier — an honest signal with caveats, not a hard gate.
  let memoryTier: "sufficient" | "tight" | "unknown" = "unknown";
  if (
    typeof memory.totalMem === "number" &&
    typeof memory.freeMem === "number" &&
    memory.totalMem > 0 &&
    Number.isFinite(memory.freeMem)
  ) {
    const freeRatio = memory.freeMem / memory.totalMem;
    memoryTier = freeRatio >= 0.25 ? "sufficient" : "tight";
  }

  // §5: a reduced window still proceeds, but in a reduced mode with a warning.
  if (available && kvTier === "reduced") {
    suggestion =
      "Finestra di contesto ridotta: la configurazione agentica procederà in modalità ridotta con un avviso.";
  }

  return {
    modelId,
    family,
    contextWindow,
    kvTier,
    memoryTier,
    memoryCaveats: [...MEMORY_CAVEATS],
    available,
    reason,
    suggestion,
  };
}

/** Scrub secret-looking material from an error string. The caller's apiKey is
 *  explicitly removed (defence in depth), plus common credential patterns. The
 *  result is truncated so a huge probe error cannot leak or bloat the report. */
function sanitizeError(s: string, secret?: string): string {
  let out = s;
  if (secret && secret.length > 0) {
    out = out.split(secret).join("[redatto]");
  }
  return out
    .replace(/bearer\s+[A-Za-z0-9._~+/=-]+/gi, "bearer [redatto]")
    .replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi, "$1=[redatto]")
    .slice(0, 200);
}

/** Probe a provider through the discovery seam. Fail-closed: an absent seam,
 *  a malformed result or a throwing seam all yield "unreachable" — the module
 *  never reports a provider as reachable on a doubt. Errors are sanitized so
 *  the apiKey is never echoed. */
export async function probeProvider(
  input: ProviderProbeInput,
  seam?: ProviderProbe,
): Promise<ProviderProbeResult> {
  if (!seam) {
    return {
      reachable: false,
      models: [],
      error: "Nessun probe configurato: il provider non risulta raggiungibile (fail-closed).",
    };
  }
  let result: ProviderProbeResult;
  try {
    result = await seam(input);
  } catch (e) {
    return { reachable: false, models: [], error: "Probe fallito: " + sanitizeError(String(e), input.apiKey) };
  }
  if (!result || typeof result !== "object" || typeof result.reachable !== "boolean") {
    return { reachable: false, models: [], error: "Risposta del probe non valida: fail-closed." };
  }
  const models = Array.isArray(result.models)
    ? result.models.filter((m): m is string => typeof m === "string")
    : [];
  return {
    reachable: result.reachable,
    models,
    error: result.error ? sanitizeError(result.error, input.apiKey) : undefined,
  };
}

/** Discovery + verification orchestration input. */
export interface DiscoveryInput {
  kind: ProviderKind;
  baseUrl?: string;
  apiKey?: string;
  model?: string; // user-selected model, when already known
  memory?: MemorySignal;
}

/** Discovery + verification outcome. */
export interface DiscoveryResult {
  kind: ProviderKind;
  probe: ProviderProbeResult;
  verifiedModels: CapabilityVerification[]; // one per candidate model
  selectedVerification?: CapabilityVerification; // present when a model was requested
}

/** Discover a provider and verify candidate models. Fail-closed end to end:
 *  an unreachable probe yields no discovered models, but the requested model is
 *  ALWAYS verified (even when the probe found nothing) so the caller has a
 *  definitive verdict on the user's choice. */
export async function discoverAndVerify(
  input: DiscoveryInput,
  seam?: ProviderProbe,
): Promise<DiscoveryResult> {
  const probe = await probeProvider(
    { kind: input.kind, baseUrl: input.baseUrl, apiKey: input.apiKey, model: input.model },
    seam,
  );
  const memory = input.memory ?? {};

  // Candidate order: the requested model first, then discovered models (deduped).
  const candidates: string[] = [];
  if (input.model) candidates.push(input.model);
  for (const m of probe.models) {
    if (!candidates.includes(m)) candidates.push(m);
  }

  const verifiedModels: CapabilityVerification[] = candidates.map((m) =>
    verifyModelCapability(m, memory),
  );
  const selectedVerification = input.model
    ? verifiedModels.find((v) => v.modelId === input.model)
    : undefined;

  return { kind: input.kind, probe, verifiedModels, selectedVerification };
}

/** WC01 integration hook (REV-G-001-83 §6): map the discovery verdict onto the
 *  `composed` map consumed by buildCapabilityRegistry. Fail-closed:
 *  models.provider is marked configured ONLY when the selected model is
 *  verified available; models.local additionally requires a reachable
 *  local/server provider. An unverified model leaves the key ABSENT (never
 *  optimistically true), so the registry keeps the capability "installed"
 *  (not configured) rather than claiming it operational. This hook grants no
 *  privilege and performs no side effect — it only describes what the
 *  verification established. */
export function toCapabilityRuntimeInput(
  result: DiscoveryResult,
  now?: number,
): CapabilityRuntimeInput {
  const verified = result.selectedVerification?.available === true;
  const composed: Record<string, boolean> = {};
  if (verified) composed["models.provider"] = true;
  if (verified && (result.kind === "local" || result.kind === "server") && result.probe.reachable) {
    composed["models.local"] = true;
  }
  const input: CapabilityRuntimeInput = { composed };
  if (typeof now === "number") input.now = now;
  return input;
}
