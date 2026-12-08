// OI - core/context: budget accounting. Token estimation + overflow classification.
// A-002: accounting is derived from the FINAL serialized view (single source of truth),
// not from a separate pre-render estimate that can drift from what is actually presented.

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

// A-002: the accounting cost model IS the render module's output. There is exactly one
// serialization used for both presentation and token accounting, so tokensUsed can never
// diverge from the text actually shown (REV-A-001-01: "Make final serialized context the
// accounting source of truth").
export function accountAtom(atom: ContextAtom, decision: Decision, tokenizer: Tokenizer): number {
  return tokenizer.estimate(renderAtom(atom, decision));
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
  const mandatoryTokens = mandatory.reduce((n, a) => n + accountAtom(a, decision, tokenizer), 0);
  const optionalTokens = optional.reduce((n, a) => n + accountAtom(a, decision, tokenizer), 0);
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
    const cost = accountAtom(atom, decision, tokenizer);
    if (used + cost <= remaining) {
      kept.push(atom);
      used += cost;
    } else {
      dropped.push(atom);
    }
  }
  return { kept, dropped, used };
}
