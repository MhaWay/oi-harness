// OI - core/context: budget accounting. Token estimation + overflow classification.
// A-002 rev-02 (P0-02): the accounting source of truth is the FULL serialized text,
// not a sum of per-atom estimates. Separators and tokenizer non-additivity are
// accounted for by measuring the actual rendered string.

import type { Budget, ContextAtom, CompileStatus, Decision } from "./types.ts";
import type { Tokenizer } from "./types.ts";
import { renderAtom } from "./render.ts";

export class BudgetOverflowError extends Error {
  readonly status: CompileStatus;
  readonly detail: string;
  constructor(status: CompileStatus, detail: string) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

// Mandatory content = L0 atoms + atoms of any kind listed in decision.requiredKinds.
export function isMandatory(atom: ContextAtom, decision: Decision): boolean {
  if (atom.layer === 0) return true;
  if (decision.requiredKinds && decision.requiredKinds.includes(atom.kind)) return true;
  return false;
}

export function liveAtoms(atoms: ContextAtom[], decision: Decision): ContextAtom[] {
  const now = Date.parse(decision.now);
  return atoms.filter((a) => {
    if (!Number.isFinite(now)) return true;
    if (a.temporal.expiresAt) {
      const exp = Date.parse(a.temporal.expiresAt);
      if (Number.isFinite(exp) && exp <= now) return false;
    }
    return true;
  });
}

// P0-02: estimate cost of a single atom for packing heuristics only.
// The FINAL accounting always uses estimateFullText on the concatenated view.
export function estimateAtomCost(atom: ContextAtom, decision: Decision, tokenizer: Tokenizer): number {
  return tokenizer.estimate(renderAtom(atom, decision));
}

// P0-02: estimate cost of the full rendered text (the accounting source of truth).
export function estimateFullText(atoms: ContextAtom[], decision: Decision, tokenizer: Tokenizer): number {
  if (atoms.length === 0) return 0;
  const text = atoms.map((a) => renderAtom(a, decision)).join("\n\n");
  return tokenizer.estimate(text);
}

// Classify the budget fit. Throws BudgetOverflowError when mandatory content alone
// exceeds the ceiling: the compiler must prefer NOT deciding (fail-closed, CTX-01).
export function classifyBudget(
  mandatory: ContextAtom[],
  optional: ContextAtom[],
  budget: Budget,
  tokenizer: Tokenizer,
  decision: Decision,
): { status: CompileStatus; mandatoryTokens: number; optionalTokens: number } {
  if (!Number.isInteger(budget.maxTokens) || budget.maxTokens < 0) {
    throw new BudgetOverflowError("INVALID_BUDGET", "budget.maxTokens must be a non-negative integer");
  }
  const mandatoryTokens = estimateFullText(mandatory, decision, tokenizer);
  const optionalTokens = estimateFullText(optional, decision, tokenizer);
  if (mandatoryTokens > budget.maxTokens) {
    throw new BudgetOverflowError(
      "BUDGET_EXCEEDED",
      "mandatory content (" + mandatoryTokens + " tok) exceeds budget ceiling (" + budget.maxTokens + " tok)",
    );
  }
  if (budget.mandatoryFloorTokens !== undefined && budget.mandatoryFloorTokens > budget.maxTokens) {
    throw new BudgetOverflowError("INVALID_BUDGET", "mandatoryFloorTokens exceeds maxTokens");
  }
  return { status: "OK", mandatoryTokens, optionalTokens };
}

// Fill optional content under the remaining budget, newest first (stable by createdAt desc, then id).
// Uses per-atom estimates for packing efficiency; the compiler re-verifies the final
// concatenated text with estimateFullText and drops optional atoms if the total exceeds budget.
export function fitOptional(
  optional: ContextAtom[],
  remaining: number,
  tokenizer: Tokenizer,
  decision: Decision,
): { kept: ContextAtom[]; dropped: ContextAtom[]; used: number } {
  const sorted = [...optional].sort((a, b) => {
    const ta = Date.parse(a.temporal.createdAt) || 0;
    const tb = Date.parse(b.temporal.createdAt) || 0;
    if (tb !== ta) return tb - ta;
    return a.id.localeCompare(b.id);
  });
  const kept: ContextAtom[] = [];
  const dropped: ContextAtom[] = [];
  let used = 0;
  for (const atom of sorted) {
    const cost = estimateAtomCost(atom, decision, tokenizer);
    if (used + cost <= remaining) {
      kept.push(atom);
      used += cost;
    } else {
      dropped.push(atom);
    }
  }
  return { kept, dropped, used };
}
