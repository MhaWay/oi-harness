#!/usr/bin/env node
// G-R08-P13-A — Adaptive Context Selection: real context anatomy.
//
// Reconstructs the OI static context base OFFLINE (same compiler, same
// preserved inputs as the P11 audit) and dumps the RAW component text so a
// downstream step can tokenize each component with the REAL model tokenizer
// (instead of the chars/4 heuristic). Anchors to the P12 campaign's MEASURED
// per-request prompt-token arrays.
//
// Classification per component:
//   RECONSTRUCTED — deterministically recomputed offline (same compiler/inputs).
//   MEASURED      — tokenized with the real tokenizer offline, or read from
//                   the P12 persisted per-request usage captures.
// Runs under the offline guard: ZERO provider requests asserted.
//
// No import-time side effects: runs only as the process entry.
import { readFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";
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
const P12_STATE = "/home/mhaway/benchmarks/oi-pilot-2026-12/forensics/p12-spark-campaign-2026-12-23/spark-state.json";
const OUT = (process.argv.indexOf("--out") >= 0 ? process.argv[process.argv.indexOf("--out") + 1] : "") || "/tmp/p13-anatomy-components.json";

// Pure parser for the CHAT_SYSTEM string-concatenation (NO eval; literals joined by '+').
function extractChatSystem() {
  const src = readFileSync(CHAT_TS, "utf-8");
  const start = src.indexOf("const CHAT_SYSTEM =");
  if (start < 0) throw new Error("CHAT_SYSTEM not found");
  const eq = src.indexOf("=", start);
  let i = eq + 1, depth = 0, inStr = false, quote = "", end = -1;
  while (i < src.length) {
    const c = src[i];
    if (inStr) { if (c === "\\") { i += 2; continue; } if (c === quote) inStr = false; i += 1; continue; }
    if (c === "\"" || c === "'" || c === "`") { inStr = true; quote = c; i += 1; continue; }
    if (c === "(" || c === "[" || c === "{") { depth += 1; i += 1; continue; }
    if (c === ")" || c === "]" || c === "}") { depth -= 1; i += 1; continue; }
    if (c === ";" && depth === 0) { end = i; break; }
    i += 1;
  }
  if (end < 0) throw new Error("CHAT_SYSTEM terminator not found");
  const expr = src.slice(eq + 1, end);
  const parts = []; let cur = "", d = 0, s = false, q = "";
  for (let j = 0; j < expr.length; j += 1) {
    const c = expr[j];
    if (s) { cur += c; if (c === "\\") { cur += expr[j + 1] ?? ""; j += 1; continue; } if (c === q) s = false; continue; }
    if (c === "\"" || c === "'" || c === "`") { s = true; q = c; cur += c; continue; }
    if (c === "(" || c === "[" || c === "{") { d += 1; cur += c; continue; }
    if (c === ")" || c === "]" || c === "}") { d -= 1; cur += c; continue; }
    if (c === "+" && d === 0) { parts.push(cur); cur = ""; continue; }
    cur += c;
  }
  parts.push(cur);
  let out = "";
  for (const p of parts) {
    const t = p.trim(); if (!t) continue;
    const m = t.match(/^"((?:[^"\\]|\\.)*)"$/s) || t.match(/^'((?:[^'\\]|\\.)*)'$/s) || t.match(/^`((?:[^`\\]|\\.)*)`$/s);
    if (!m) throw new Error("non-literal CHAT_SYSTEM part: " + t.slice(0, 50));
    out += m[1].replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\"/g, "\"").replace(/\\'/g, "'").replace(/\\\\/g, "\\");
  }
  return out;
}

async function anatomy() {
  const guard = installOfflineGuard();
  try {
    const out = {
      phase: "G-R08-P13-A context anatomy",
      generatedAt: new Date().toISOString(),
      method: "OFFLINE reconstruction (same compiler/inputs as P11) + raw component dump for real-tokenizer tokenization; anchored to P12 MEASURED per-request tokens",
    };

    const chatSystem = extractChatSystem();
    out.systemPrompt = { classification: "RECONSTRUCTED", chars: chatSystem.length, text: chatSystem };

    const server = await startChatServer("TC-11");
    let catalogTools, taskMessage;
    try {
      const catalog = await (await fetch(server.url + "/catalog")).json();
      const task = await (await fetch(server.url + "/task")).json();
      catalogTools = catalog.tools ?? [];
      taskMessage = String(task.user_message ?? "");
    } finally { server.close(); }
    out.toolCatalog = { classification: "RECONSTRUCTED", toolCount: catalogTools.length, chars: JSON.stringify(catalogTools).length, text: JSON.stringify(catalogTools) };
    out.taskMessage = { classification: "RECONSTRUCTED", chars: taskMessage.length, text: taskMessage };

    const dataDirs = existsSync(FORENSICS_DIR)
      ? readdirSync(FORENSICS_DIR).filter((d) => d.startsWith("oi-p04-chat-data-") && existsSync(join(FORENSICS_DIR, d, "sessions", "main.json")))
      : [];
    if (!dataDirs.length) throw new Error("no preserved runtime store under " + FORENSICS_DIR);
    const dataDir = join(FORENSICS_DIR, dataDirs[0]);
    const snapshot = buildShadowSnapshot({
      sessions: new SessionsStore(dataDir), sessionId: "main",
      memory: new MemoryStore(dataDir), grants: new GrantsStore(dataDir),
      host: () => ({ platform: "linux", arch: "x64", hostname: "p04-controlled" }),
      memoryQuery: taskMessage, principalId: "p04-chatrun", governed: false,
    });
    const oiResult = await buildAuthoritativeContext({
      snapshot,
      deployment: { providerId: "p04-provider", modelId: "qwen4-35b", configuredContextWindow: 131072 },
      runtimeConfig: { sessionOutputReserve: 2048 },
      currentUserMessage: taskMessage,
      tools: catalogTools,
      accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
      systemPrompt: chatSystem,
      contextBudget: { maxTokens: 4000 },
    });
    if (!oiResult.ok || !oiResult.request) throw new Error("OI reconstruction failed: " + (oiResult.errors ?? []).join("; "));
    const messages = oiResult.request.messages ?? [];
    out.compiledContext = {
      classification: "RECONSTRUCTED",
      store: dataDirs[0],
      messageCount: messages.length,
      messages: messages.map((m) => ({
        role: m.role,
        layer: m.provenance?.layer ?? null,
        kind: m.provenance?.kind ?? null,
        sourceId: m.provenance?.sourceId ?? null,
        chars: String(m.content ?? "").length,
        text: String(m.content ?? ""),
      })),
    };

    let p12Anchors = { classification: "NOT_MEASURED", reason: "P12 state not found" };
    if (existsSync(P12_STATE)) {
      const st = JSON.parse(readFileSync(P12_STATE, "utf-8"));
      const recs = Object.values(Object.values(st.configs)[0].records);
      const firstReq = [], allReq = [];
      for (const r of recs) {
        const arr = r.metrics?.perRequestPromptTokens;
        if (Array.isArray(arr) && arr.length) { firstReq.push(arr[0]); allReq.push(...arr); }
      }
      const mean = (a) => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null;
      p12Anchors = {
        classification: "MEASURED (P12 gateway usage captures, per-request)",
        source: "spark-state.json perRequestPromptTokens",
        records: recs.length,
        firstRequestTokens: { n: firstReq.length, mean: mean(firstReq), min: Math.min(...firstReq), max: Math.max(...firstReq) },
        allRequestsTokens: { n: allReq.length, mean: mean(allReq), min: Math.min(...allReq), max: Math.max(...allReq) },
      };
    }
    out.p12MeasuredAnchors = p12Anchors;

    out.offlineGuard = { providerRequests: guard.count(), classification: "MEASURED (guard counter)" };
    if (guard.count() !== 0) throw new Error("anatomy made provider requests: " + guard.count());
    return out;
  } finally { guard.restore(); }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    const result = await anatomy();
    writeFileSync(OUT, JSON.stringify(result, null, 2) + "\n");
    console.error("P13-A anatomy components written to " + OUT);
    console.error("systemPrompt chars=" + result.systemPrompt.chars +
      " | catalog tools=" + result.toolCatalog.toolCount + " chars=" + result.toolCatalog.chars +
      " | compiled messages=" + result.compiledContext.messageCount +
      " | P12 firstReq mean=" + (result.p12MeasuredAnchors.firstRequestTokens ? result.p12MeasuredAnchors.firstRequestTokens.mean : "n/d"));
  } catch (err) {
    console.error("P13-A anatomy failed: " + String(err));
    process.exit(1);
  }
}
