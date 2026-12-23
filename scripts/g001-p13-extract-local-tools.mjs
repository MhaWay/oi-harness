#!/usr/bin/env node
// G-R08-P13 — extract the LOCAL_TOOLS definitions from chat.ts OFFLINE.
//
// LOCAL_TOOLS is a pure data literal in packages/gateway/src/chat.ts (not
// exported). This helper bracket-matches the literal and evaluates it in an
// EMPTY vm sandbox with a timeout (no imports, no side effects, no provider
// access) so the offline token-budget audit can measure its token cost with
// the real tokenizer. Writes JSON to argv[2] (default /tmp/p13-local-tools.json).
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CHAT = join(SCRIPT_DIR, "..", "packages", "gateway", "src", "chat.ts");
const OUT = process.argv[2] || "/tmp/p13-local-tools.json";

const src = readFileSync(CHAT, "utf-8");
const start = src.indexOf("const LOCAL_TOOLS =");
if (start < 0) throw new Error("LOCAL_TOOLS not found in chat.ts");
const bracketStart = src.indexOf("[", start);
let depth = 0, inStr = false, quote = "", end = -1;
for (let i = bracketStart; i < src.length; i++) {
  const c = src[i];
  if (inStr) {
    if (c === "\\") { i++; continue; }
    if (c === quote) inStr = false;
    continue;
  }
  if (c === '"' || c === "'" || c === "`") { inStr = true; quote = c; continue; }
  if (c === "[") depth++;
  else if (c === "]") { depth--; if (depth === 0) { end = i; break; } }
}
if (end < 0) throw new Error("LOCAL_TOOLS terminator not found");
const literal = src.slice(bracketStart, end + 1);
const tools = vm.runInNewContext("(" + literal + ")", Object.create(null), { timeout: 1000 });
writeFileSync(OUT, JSON.stringify(tools, null, 2) + "\n");
console.error("P13 LOCAL_TOOLS extracted:", tools.length, "tools ->", OUT);
