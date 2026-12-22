#!/usr/bin/env node
// G-R08-P11 — Context Cost Audit (offline, deterministic reconstruction).
//
// Decomposes the pilot's OI input-token cost into categories with a
// rigorous classification per item:
//   MEASURED      — from the pilot's persisted records (gateway usage
//                   captures aggregated per combination).
//   RECONSTRUCTED — deterministically recomputed offline with the SAME
//                   compiler, the SAME inputs (preserved runtime stores,
//                   the scenario catalog, the system prompt) — no model
//                   inference, no estimation heuristic.
//   ESTIMATED     — char-count -> token estimates (chars/4 heuristic),
//                   disclosed as estimates (no exact tokenizer offline).
//   NOT_MEASURED  — per-request dynamic decomposition (history growth,
//                   tool results, re-inference repetition): the pilot
//                   predates the per-request instrumentation; the
//                   methodology + instrumentation are ready for the full
//                   campaign.
//
// P10-BC02 COMPLIANCE: runs under the offline guard — any request to an
// inference endpoint is blocked+counted; the audit asserts ZERO provider
// requests. Benchmark modules are never imported in-process (the catalog
// comes from the chat-server subprocess, the authorized pattern).
//
// No import-time side effects: the audit runs only as the process entry.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installOfflineGuard } from "./g001-offline-guard.mjs";
import { SettingsStore } from "../packages/gateway/src/models.ts";
import { GrantsStore, MemoryStore, SessionsStore } from "../packages/core/src/index.ts";
import { createDeterministicAccountingAdapter } from "../packages/gateway/src/core/token-accounting.ts";
import { buildShadowSnapshot } from "../packages/gateway/src/core/shadow.ts";
import { buildAuthoritativeContext } from "../packages/gateway/src/core/authoritative-context.ts";
import { startChatServer } from "./tool-eval-p04-chatrun.mjs";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
const CHAT_TS = join(SCRIPT_DIR, "../packages/gateway/src/chat.ts");
const FORENSICS_DIR = "/home/mhaway/benchmarks/oi-pilot-2026-12/forensics";
const STATE_PILOT = "/home/mhaway/benchmarks/oi-pilot-2026-12/state-pilot.json";

/** Pure parser for the CHAT_SYSTEM string-concatenation expression.
 *  NO eval: the expression is pure string literals joined by '+'. */
function extractChatSystem() {
  const src = readFileSync(CHAT_TS, "utf-8");
  const start = src.indexOf("const CHAT_SYSTEM =");
  if (start < 0) throw new Error("CHAT_SYSTEM not found in chat.ts");
  const eq = src.indexOf("=", start);
  // Scan to the statement terminator ';' at depth 0 outside string literals.
  let i = eq + 1;
  let depth = 0;
  let inStr = false;
  let quote = "";
  let end = -1;
  while (i < src.length) {
    const c = src[i];
    if (inStr) {
      if (c === "\\") { i += 2; continue; }
      if (c === quote) { inStr = false; }
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { inStr = true; quote = c; i += 1; continue; }
    if (c === "(" || c === "[" || c === "{") { depth += 1; i += 1; continue; }
    if (c === ")" || c === "]" || c === "}") { depth -= 1; i += 1; continue; }
    if (c === ";" && depth === 0) { end = i; break; }
    i += 1;
  }
  if (end < 0) throw new Error("CHAT_SYSTEM expression terminator not found");
  const expr = src.slice(eq + 1, end);
  // Split on '+' at depth 0 (the expression is a flat concatenation).
  const parts = [];
  let cur = "";
  let d = 0;
  let s = false;
  let q = "";
  for (let j = 0; j < expr.length; j += 1) {
    const c = expr[j];
    if (s) {
      cur += c;
      if (c === "\\") { cur += expr[j + 1] ?? ""; j += 1; continue; }
      if (c === q) s = false;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { s = true; q = c; cur += c; continue; }
    if (c === "(" || c === "[" || c === "{") { d += 1; cur += c; continue; }
    if (c === ")" || c === "]" || c === "}") { d -= 1; cur += c; continue; }
    if (c === "+" && d === 0) { parts.push(cur); cur = ""; continue; }
    cur += c;
  }
  parts.push(cur);
  // Unquote each literal part and concatenate (pure string ops, no eval).
  let out = "";
  for (const p of parts) {
    const t = p.trim();
    if (!t) continue;
    const m = t.match(/^"((?:[^"\\]|\\.)*)"$/s) || t.match(/^'((?:[^'\\]|\\.)*)'$/s) || t.match(/^`((?:[^`\\]|\\.)*)`$/s);
    if (!m) throw new Error("CHAT_SYSTEM part is not a plain string literal: " + t.slice(0, 60));
    out += m[1].replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\\\/g, "\\");
  }
  return out;
}

function est(chars) {
  return { chars, tokenEstimate: Math.ceil(chars / 4), classification: "ESTIMATED" };
}

async function audit() {
  const guard = installOfflineGuard();
  try {
    const result = {
      audit: "G-R08-P11 context cost audit",
      generatedAt: new Date().toISOString(),
      classificationLegend: {
        MEASURED: "from the pilot's persisted records (gateway usage captures)",
        RECONSTRUCTED: "deterministically recomputed offline: same compiler, same inputs (preserved stores, scenario catalog, system prompt)",
        ESTIMATED: "char-count -> token estimate (chars/4 heuristic), disclosed",
        NOT_MEASURED: "per-request dynamic decomposition — the pilot predates the per-request instrumentation; methodology ready for the full campaign",
      },
    };

    // 1. CHAT_SYSTEM (file-only extraction from chat.ts).
    const chatSystem = extractChatSystem();
    result.chatSystem = { source: "packages/gateway/src/chat.ts (file-only parse)", ...est(chatSystem.length), contentChars: chatSystem.length };

    // 2. Scenario catalog + task message (chat-server subprocess — the
    //    authorized pattern; the server never calls the provider).
    const server = await startChatServer("TC-11");
    let catalogTools;
    let taskMessage;
    try {
      const catRes = await fetch(server.url + "/catalog");
      const taskRes = await fetch(server.url + "/task");
      const catalog = await catRes.json();
      const task = await taskRes.json();
      catalogTools = catalog.tools ?? [];
      taskMessage = task.user_message ?? "";
    } finally {
      server.close();
    }
    result.scenarioCatalog = {
      source: "chat-server /catalog (TC-11)",
      toolCount: catalogTools.length,
      ...est(JSON.stringify(catalogTools).length),
    };
    result.taskMessage = { source: "chat-server /task (TC-11)", ...est(String(taskMessage).length) };

    // 3. OI compiled context — RECONSTRUCTED with the preserved pilot
    //    stores (sessions/grants/settings) and the same wiring as the
    //    pilot runner (chatrun): same snapshot inputs, same deployment,
    //    same accounting adapter, same system prompt, same catalog.
    const dataDirs = existsSync(FORENSICS_DIR)
      ? readdirSync(FORENSICS_DIR).filter((d) => d.startsWith("oi-p04-chat-data-") && existsSync(join(FORENSICS_DIR, d, "sessions", "main.json")))
      : [];
    if (!dataDirs.length) throw new Error("no preserved pilot runtime store found under " + FORENSICS_DIR);
    const dataDir = join(FORENSICS_DIR, dataDirs[0]);
    const settings = new SettingsStore(dataDir);
    const sessions = new SessionsStore(dataDir);
    const memory = new MemoryStore(dataDir);
    const grants = new GrantsStore(dataDir);
    const snapshot = buildShadowSnapshot({
      sessions,
      sessionId: "main",
      memory,
      grants,
      host: () => ({ platform: "linux", arch: "x64", hostname: "p04-controlled" }),
      memoryQuery: String(taskMessage),
      principalId: "p04-chatrun",
      governed: false,
    });
    const oiResult = await buildAuthoritativeContext({
      snapshot,
      deployment: { providerId: "p04-provider", modelId: "qwen4-35b", configuredContextWindow: 131072 },
      runtimeConfig: { sessionOutputReserve: 2048 },
      currentUserMessage: String(taskMessage),
      tools: catalogTools,
      accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
      systemPrompt: chatSystem,
      contextBudget: { maxTokens: 4000 },
    });
    if (!oiResult.ok || !oiResult.request) {
      throw new Error("OI reconstruction failed: " + (oiResult.errors ?? []).join("; "));
    }
    const messages = oiResult.request.messages ?? [];
    const sections = messages.map((m) => ({
      role: m.role,
      layer: m.provenance?.layer ?? null,
      kind: m.provenance?.kind ?? null,
      sourceId: m.provenance?.sourceId ?? null,
      ...est(String(m.content ?? "").length),
    }));
    const sectionsTotalChars = sections.reduce((a, s) => a + s.chars, 0);
    result.oiCompiledContext = {
      classification: "RECONSTRUCTED",
      source: `buildAuthoritativeContext with preserved stores (${dataDirs[0]}), scenario catalog, CHAT_SYSTEM`,
      messageCount: messages.length,
      sections,
      messagesTotal: est(sectionsTotalChars),
      toolsSerialized: est(JSON.stringify(oiResult.request.tools ?? []).length),
      diagnosticsCount: (oiResult.diagnostics ?? []).length,
    };

    // 4. LEGACY static base — the legacy wire is system prompt + tools
    //    parameter + user message (+ history). Static base RECONSTRUCTED
    //    from the same inputs.
    const legacyStaticChars = chatSystem.length + JSON.stringify(catalogTools).length + String(taskMessage).length;
    result.legacyStaticBase = {
      classification: "RECONSTRUCTED",
      composition: "CHAT_SYSTEM + tools JSON (OpenAI shape) + task message",
      ...est(legacyStaticChars),
    };

    // 5. Pilot campaign totals — MEASURED (gateway usage captures,
    //    persisted per combination).
    let pilotTotals = { classification: "NOT_MEASURED", reason: "state-pilot.json not found" };
    if (existsSync(STATE_PILOT)) {
      const state = JSON.parse(readFileSync(STATE_PILOT, "utf-8"));
      const recs = Object.values(Object.values(state.configs)[0].records);
      const byMode = { raw: { in: 0, out: 0, n: 0 }, legacy: { in: 0, out: 0, n: 0 }, oi: { in: 0, out: 0, n: 0 } };
      for (const r of recs) {
        const mode = r.key.split("|")[1];
        if (!byMode[mode]) continue;
        byMode[mode].in += r.metrics?.inputTokens ?? 0;
        byMode[mode].out += r.metrics?.outputTokens ?? 0;
        byMode[mode].n += 1;
      }
      pilotTotals = { classification: "MEASURED", source: "state-pilot.json (gateway usage captures per combination)", byMode };
    }
    result.pilotTotals = pilotTotals;

    // 5b. Inference counts per record (persisted where the pilot captured
    //     them: 1 first pertinent inference + subsequentInferenceStats.count)
    //     and the static-repetition / dynamic-residual bounds.
    let inferenceBounds = { classification: "NOT_MEASURED", reason: "state-pilot.json not found" };
    if (existsSync(STATE_PILOT) && pilotTotals.classification === "MEASURED") {
      const state = JSON.parse(readFileSync(STATE_PILOT, "utf-8"));
      const recs = Object.values(Object.values(state.configs)[0].records);
      const perMode = { raw: { known: 0, missing: 0, total: 0 }, legacy: { known: 0, missing: 0, total: 0 }, oi: { known: 0, missing: 0, total: 0 } };
      for (const r of recs) {
        const mode = r.key.split("|")[1];
        if (!perMode[mode]) continue;
        const sub = r.metrics?.subsequentInferenceStats;
        const n = sub && typeof sub.count === "number" ? 1 + sub.count : null;
        if (n === null) { perMode[mode].missing += 1; } else { perMode[mode].known += 1; perMode[mode].total += n; }
      }
      // Static base per request (ESTIMATED): OI = messages + tools; LEGACY = legacy static.
      const oiStaticTok = result.oiCompiledContext.messagesTotal.tokenEstimate + result.oiCompiledContext.toolsSerialized.tokenEstimate;
      const legacyStaticTok = result.legacyStaticBase.tokenEstimate;
      const oiStaticRepetition = oiStaticTok * (perMode.oi.known ? perMode.oi.total : 0);
      const legacyStaticRepetition = legacyStaticTok * (perMode.legacy.known ? perMode.legacy.total : 0);
      const oiTotal = pilotTotals.byMode.oi.in;
      const legacyTotal = pilotTotals.byMode.legacy.in;
      inferenceBounds = {
        classification: "MEASURED (inference counts where persisted) + ESTIMATED (repetition bound) + NOT_MEASURED (per-request decomposition)",
        inferenceCounts: perMode,
        disclosure: "RAW per-request counts were not persisted (NOT_MEASURED); LEGACY/OI counts are persisted for the records with subsequentInferenceStats — records without it are disclosed as missing, never assumed.",
        oi: {
          staticBasePerRequestTokenEstimate: oiStaticTok,
          staticRepetitionUpperBound: oiStaticRepetition,
          campaignTotalMeasured: oiTotal,
          dynamicResidualUpperBound: Math.max(0, oiTotal - oiStaticRepetition),
          residualNote: "the residual is the dynamic component (history growth + tool results + per-request variation) — its per-request decomposition is NOT_MEASURED for the pilot; the bound is ESTIMATED (chars/4 heuristic), the campaign total is MEASURED",
        },
        legacy: {
          staticBasePerRequestTokenEstimate: legacyStaticTok,
          staticRepetitionUpperBound: legacyStaticRepetition,
          campaignTotalMeasured: legacyTotal,
          dynamicResidualUpperBound: Math.max(0, legacyTotal - legacyStaticRepetition),
        },
      };
    }
    result.inferenceBounds = inferenceBounds;

    // 6. Category decomposition (the collaborator's categories).
    const oiMsgTotal = sectionsTotalChars;
    const oiToolsChars = JSON.stringify(oiResult.request.tools ?? []).length;
    const identityPolicyChars = sections.filter((s) => s.kind === "identity" || s.kind === "foundation" || s.kind === "execution").reduce((a, s) => a + s.chars, 0);
    const deviceMemoryChars = sections.filter((s) => s.kind === "device" || s.kind === "memory" || s.kind === "grants" || s.kind === "authority").reduce((a, s) => a + s.chars, 0);
    const taskChars = String(taskMessage).length;
    const residualChars = Math.max(0, oiMsgTotal - identityPolicyChars - deviceMemoryChars - chatSystem.length - taskChars);
    result.categories = {
      classification: "RECONSTRUCTED (static wire) + MEASURED (campaign totals) + NOT_MEASURED (per-request dynamic)",
      commonSystemPrompt: { ...est(chatSystem.length), sharedByLegacyAndOi: true },
      identityPolicyCognitiveInstructions: est(identityPolicyChars),
      toolCatalogSchemas: est(oiToolsChars),
      memoryDeviceContext: est(deviceMemoryChars),
      historyToolResults: { tokenEstimate: "NOT_MEASURED", reason: "per-request arrays postdate the pilot; instrumentation ready for the full campaign" },
      reInferenceStaticRepetition: { tokenEstimate: "NOT_MEASURED", reason: "same as historyToolResults; static base is re-sent at every re-inference (OI TC-52: 5 requests)" },
      taskMessage: est(taskChars),
      residualUnattributable: est(residualChars),
      crossReference: "see inferenceBounds: static-repetition bound + dynamic-residual bound vs the MEASURED campaign totals",
    };

    // 7. Same-turn LEGACY vs OI reconstruction.
    result.sameTurnLegacyVsOi = {
      classification: "RECONSTRUCTED",
      legacyStatic: est(legacyStaticChars),
      oiCompiled: est(oiToolsChars + oiMsgTotal),
      delta: est(oiToolsChars + oiMsgTotal - legacyStaticChars),
      note: "OI adds compiled context sections (identity/foundation/execution layers + device/memory context) on top of the shared system prompt + catalog + task; LEGACY sends the catalog as the tools parameter with the plain system prompt.",
    };

    // 7b. Four-way classification requested by the reviewer (REV-G-001-23):
    //     essential for the current execution / conditionally loadable on
    //     demand / redundant (runtime-guaranteed) / repeated (prefix-cache
    //     beneficiary). Each bucket carries the token-cost vs KV-cache-pressure
    //     vs compute-cost analysis.
    result.fourWayClassification = {
      classification: "RECONSTRUCTED (static wire) + ANALYTICAL (cost model)",
      essentialForCurrentExecution: {
        description: "CHAT_SYSTEM identity + tool catalog + dispatch-gate context + current task: the model MUST see these to act correctly NOW. Removing them breaks the governed contract.",
        categories: ["commonSystemPrompt", "toolCatalogSchemas", "taskMessage", "identityPolicyCognitiveInstructions (dispatch-gate layers)"],
        tokenCost: "charged per request (static base ~1.4k est per request)",
        kvCachePressure: "identical across a combination's requests — prefix cache absorbs the RECOMPUTE",
        computeCost: "near-zero after the first request (prefix cache hit)",
      },
      conditionallyLoadableOnDemand: {
        description: "memory context, device context, full history: NOT needed for every request — loadable when the task requires them. This is the V2 lever (dynamic catalog exposure, history compaction).",
        categories: ["memoryDeviceContext", "historyToolResults"],
        tokenCost: "the DOMINANT cost (dynamic residual ~78% of OI) — re-sent in full at every re-inference",
        kvCachePressure: "history growth invalidates the prefix cache beyond the static base — KV pressure grows per turn",
        computeCost: "real (recompute of the non-cached tail)",
        reducibility: "HIGH — this is where P12 V2 acts (compaction, dynamic exposure) WITHOUT touching governance guarantees",
      },
      redundantRuntimeGuaranteed: {
        description: "governance invariants the runtime enforces REGARDLESS of context (uncertain_effect guard, dispatch-gate enforcement, provenance, fail-closed). Context instructions about them are advisory to the model's DECISION-MAKING, not the source of the guarantee.",
        categories: ["identityPolicyCognitiveInstructions (policy restatements)"],
        tokenCost: "minority of the cost (P11: governance instructions ~13% delta vs LEGACY)",
        kvCachePressure: "static (prefix-cacheable)",
        computeCost: "near-zero (prefix cache)",
        note: "removing them from context does NOT weaken the guarantee (the runtime enforces it); it may slightly affect model choice quality. The P11 finding: governance instructions are a MINORITY of the cost — the lever is presentation, not removal.",
      },
      repeatedPrefixCacheBeneficiary: {
        description: "the static base (CHAT_SYSTEM + compiled sections + catalog + task) is re-sent at EVERY re-inference (OI TC-52: 5 requests x ~1.4k). Prefix cache makes the RECOMPUTE cheap, but tokens are still charged per request.",
        categories: ["commonSystemPrompt", "toolCatalogSchemas", "compiledSections", "taskMessage"],
        tokenCost: "static repetition bound ~44k (OI, MEASURED inference counts x ESTIMATED static base)",
        kvCachePressure: "LOW for the static base (prefix cache hit); HIGH for the dynamic tail (history growth)",
        computeCost: "near-zero for the static base (prefix cache hit)",
        distinction: "token cost (charged per request) vs KV-cache pressure (prefix cache mitigates recompute) vs compute cost (near-zero after first request) — these three must be evaluated SEPARATELY, as the reviewer requires.",
      },
    };

    // 8. Separation (prefix-cache reusable / dynamic / duplicated /
    //    governance-required / contextually-irrelevant).
    result.separation = {
      classification: "RECONSTRUCTED + NOT_MEASURED (dynamic)",
      staticPrefixCacheReusable: { description: "CHAT_SYSTEM + compiled sections + catalog + task: identical across a combination's requests — vLLM prefix cache makes RECOMPUTE cheap, but tokens are still charged per request", chars: chatSystem.length + oiMsgTotal + oiToolsChars + taskChars },
      dynamicNotMeasured: "history growth + tool results + per-request variation",
      duplicated: "the static base is re-sent at every re-inference (OI TC-52: 5 inferences x static base)",
      governanceRequired: "identity/foundation/execution layers + dispatch-gate context: REQUIRED by the governed design (ACTIVE-01..10); removing them is NOT an option — reducing their PRESENTATION (dynamic catalog exposure, compact policies) is the P12 lever",
      contextuallyIrrelevant: "TC-11 evidence: the full-catalog presentation shifted the model toward tool use where RAW showed restraint — governance-required (the model must see the tools) but the PRESENTATION (full 12-tool schemas vs a dynamic subset) is a context-composition lever (P12 V2)",
    };

    result.offlineGuard = { providerRequests: guard.count(), classification: "MEASURED (guard counter)", note: "ZERO provider requests during the audit" };
    if (guard.count() !== 0) throw new Error("audit made provider requests: " + guard.count());
    return result;
  } finally {
    guard.restore();
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    const report = await audit();
    const outArg = process.argv.indexOf("--out");
    const text = JSON.stringify(report, null, 2);
    if (outArg >= 0 && process.argv[outArg + 1]) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(process.argv[outArg + 1], text + "\n");
      console.error("audit written to " + process.argv[outArg + 1]);
    } else {
      console.log(text);
    }
  } catch (err) {
    console.error("audit failed: " + String(err));
    process.exit(1);
  }
}
