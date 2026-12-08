// OI - core/context: budget accounting. Token estimation + overflow classification.

import type { Budget, ContextAtom, CompileStatus, Decision } from "./types.ts";
import type { Tokenizer } from "./types.ts";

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
  const mandatoryTokens = mandatory.reduce((n, a) => n + tokenizer.estimate(renderAtom(a, decision)), 0);
  const optionalTokens = optional.reduce((n, a) => n + tokenizer.estimate(renderAtom(a, decision)), 0);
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
    const cost = tokenizer.estimate(renderAtom(atom, decision));
    if (used + cost <= remaining) {
      kept.push(atom);
      used += cost;
    } else {
      dropped.push(atom);
    }
  }
  return { kept, dropped, used };
}

// Minimal deterministic rendering used for accounting; the render module owns the
// final presentation. Kept here so budget and render agree on the cost model.
export function renderAtom(atom: ContextAtom, _decision: Decision): string {
  return JSON.stringify({ id: atom.id, layer: atom.layer, kind: atom.kind, payload: atom.payload });
}
