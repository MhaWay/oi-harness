// OI - core/context: compiler. The ONLY public entry is compile(decision, budget).
// RFC-0001: the loop never sees retrieval/compression/ranking. Fail-closed: CTX-01/CTX-04.

import type { Budget, ContextAtom, ContextSource, CompileStatus, Decision, ContextView, MemoryPort, Tokenizer } from "./types.ts";
import { classifyBudget, fitOptional, isMandatory, liveAtoms, BudgetOverflowError } from "./budget.ts";

export interface CompileOptions {
  sources: ContextSource[];
  memory?: MemoryPort;
  tokenizer: Tokenizer;
  dedupe?: boolean; // default true
}

function defaultTokenizer(): Tokenizer {
  // 1 token ~= 4 chars is a crude but deterministic estimate; deterministic is the point.
  return { estimate: (text) => Math.ceil(text.length / 4) };
}

export async function compile(
  decision: Decision,
  budget: Budget,
  opts: CompileOptions,
): Promise<ContextView> {
  const tokenizer = opts.tokenizer ?? defaultTokenizer();
  const collected: ContextAtom[] = [];
  const errors: string[] = [];

  for (const source of opts.sources) {
    try {
      const atoms = await source.collect(decision);
      collected.push(...atoms);
    } catch (err) {
      // CTX-01: source failures are declared, never swallowed silently.
      errors.push("source " + source.id + ": " + (err instanceof Error ? err.message : String(err)));
    }
  }
  if (opts.memory) {
    try {
      const atoms = await opts.memory.list(2, 100); // L2 knowledge sweep
      collected.push(...atoms);
    } catch (err) {
      errors.push("memory.list: " + (err instanceof Error ? err.message : String(err)));
    }
  }

  const live = liveAtoms(collected, decision);
  const omissions: { atomId: string; reason: "expired" | "duplicate" | "budget" }[] = [];

  const seen = new Map<string, ContextAtom>();
  for (const atom of live) {
    if (opts.dedupe !== false && seen.has(atom.id)) {
      omissions.push({ atomId: atom.id, reason: "duplicate" });
      continue;
    }
    seen.set(atom.id, atom);
  }

  const mandatory: ContextAtom[] = [];
  const optional: ContextAtom[] = [];
  for (const atom of seen.values()) {
    (isMandatory(atom, decision) ? mandatory : optional).push(atom);
  }

  // Missing required kinds are fatal (fail-closed): a view without them must NOT be produced.
  for (const kind of decision.requiredKinds ?? []) {
    if (!seen.has("kind:" + kind) && !Array.from(seen.values()).some((a) => a.kind === kind)) {
      return {
        atoms: [],
        text: "",
        status: "MISSING_REQUIRED_KIND" as CompileStatus,
        tokensUsed: 0,
        omissions,
        errors: errors.concat(["missing required kind: " + kind]),
      };
    }
  }

  let keptOptional: ContextAtom[] = [];
  let mandatoryTokens = 0;
  try {
    const fit = classifyBudget(mandatory, optional, budget, tokenizer, decision);
    mandatoryTokens = fit.mandatoryTokens;
    const remaining = budget.maxTokens - mandatoryTokens;
    const fill = fitOptional(optional, remaining, tokenizer, decision);
    keptOptional = fill.kept;
    for (const dropped of fill.dropped) omissions.push({ atomId: dropped.id, reason: "budget" });
  } catch (err) {
    if (err instanceof BudgetOverflowError) {
      return {
        atoms: [],
        text: "",
        status: err.status,
        tokensUsed: 0,
        omissions,
        errors: errors.concat([err.detail]),
      };
    }
    throw err;
  }

  const atoms = [...mandatory, ...keptOptional].sort((a, b) => {
    if (a.layer !== b.layer) return a.layer - b.layer;
    return a.id.localeCompare(b.id);
  });
  const tokensUsed = mandatoryTokens + keptOptional.reduce((n, a) => n + tokenizer.estimate(JSON.stringify(a.payload)), 0);

  return { atoms, text: "", status: "OK", tokensUsed, omissions, errors };
}
