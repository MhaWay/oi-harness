// OI - core/context: compiler. The ONLY public entry is compile(decision, budget).
// RFC-0001: the loop never sees retrieval/compression/ranking. Fail-closed: CTX-01/CTX-04.
// A-002: discriminated CompileResult; tokensUsed derived from the final serialized view;
// mandatory source failures fail closed; untrusted privileged atoms fail closed;
// requiredKinds validated by atom.kind only (never by atom id); omissions fully classified.

import type {
  Budget,
  ContextAtom,
  ContextSource,
  CompileStatus,
  CompileResult,
  Decision,
  ContextView,
  MemoryPort,
  Tokenizer,
  Omission,
} from "./types.ts";
import { isPrivilegedKind } from "./types.ts";
import { classifyBudget, fitOptional, isMandatory, liveAtoms, accountAtom, BudgetOverflowError } from "./budget.ts";
import { renderAtom } from "./render.ts";

export interface CompileOptions {
  sources: ContextSource[];
  memory?: MemoryPort;
  tokenizer: Tokenizer;
  dedupe?: boolean; // default true
  // CTX-04 defense-in-depth: when provided, the compiler rejects privileged (grant/identity)
  // atoms whose origin is not in this set. The primary enforcement is the atom-factory
  // (construction-time gate); this is a second layer. When NOT provided, the compiler
  // trusts the atom-factory's output and does not re-check (the factory is the gate).
  trustedOrigins?: string[];
}

function defaultTokenizer(): Tokenizer {
  return { estimate: (text) => Math.ceil(text.length / 4) };
}

function fail(
  status: Exclude<CompileStatus, "OK">,
  errors: string[],
  omissions: Omission[],
): CompileResult {
  return { ok: false, status, errors, omissions };
}

export async function compile(
  decision: Decision,
  budget: Budget,
  opts: CompileOptions,
): Promise<CompileResult> {
  const tokenizer = opts.tokenizer ?? defaultTokenizer();
  const collected: ContextAtom[] = [];
  const errors: string[] = [];
  const omissions: Omission[] = [];

  // CTX-01: a mandatory source failure fails the compile closed.
  let mandatorySourceFailed = false;

  for (const source of opts.sources) {
    try {
      const atoms = await source.collect(decision);
      collected.push(...atoms);
    } catch (err) {
      const msg = "source " + source.id + ": " + (err instanceof Error ? err.message : String(err));
      errors.push(msg);
      if (source.mandatory) mandatorySourceFailed = true;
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

  if (mandatorySourceFailed) {
    return fail("SOURCE_FAILURE", errors, omissions);
  }

  const live = liveAtoms(collected, decision);

  // CTX-04 defense-in-depth: when trustedOrigins is provided, reject privileged atoms
  // from untrusted origins BEFORE any other processing. The atom-factory is the primary
  // construction gate; this is a second layer for atoms that bypassed it.
  let untrustedFound = false;
  if (opts.trustedOrigins !== undefined) {
    const trusted = new Set(opts.trustedOrigins);
    const accepted: ContextAtom[] = [];
    for (const atom of live) {
      if (isPrivilegedKind(atom.kind) && !trusted.has(atom.origin)) {
        omissions.push({ atomId: atom.id, reason: "untrusted" });
        errors.push("untrusted privileged atom: " + atom.id + " (origin " + atom.origin + ", kind " + atom.kind + ")");
        untrustedFound = true;
        continue;
      }
      accepted.push(atom);
    }
    if (untrustedFound) {
      return fail("UNTRUSTED_ATOM", errors, omissions);
    }
    // Replace live with accepted (filtered) for the rest of the pipeline.
    live.length = 0;
    live.push(...accepted);
  }

  // Dedupe by id (CTX-03: duplicates declared).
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

  // A-002: requiredKinds validated by atom.kind ONLY.
  for (const kind of decision.requiredKinds ?? []) {
    const present = Array.from(seen.values()).some((a) => a.kind === kind);
    if (!present) {
      return fail("MISSING_REQUIRED_KIND", errors.concat(["missing required kind: " + kind]), omissions);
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
      return fail(err.status, errors.concat([err.detail]), omissions);
    }
    throw err;
  }

  const atoms = [...mandatory, ...keptOptional].sort((a, b) => {
    if (a.layer !== b.layer) return a.layer - b.layer;
    return a.id.localeCompare(b.id);
  });

  // A-002: tokensUsed is computed from the FINAL serialized atoms using the same
  // renderAtom that presentation uses — the accounting source of truth is the view itself.
  const tokensUsed = atoms.reduce((n, a) => n + accountAtom(a, decision, tokenizer), 0);

  const view: ContextView = {
    atoms,
    text: atoms.map((a) => renderAtom(a, decision)).join("\n\n"),
    tokensUsed,
    omissions,
  };
  return { ok: true, status: "OK", view };
}
