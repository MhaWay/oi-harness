// OI - core/context: public surface. The loop imports ONLY from here.

export * from "./types.ts";
export { compile, type CompileOptions } from "./compiler.ts";
export { renderView, renderAtom } from "./render.ts";
export { isMandatory, liveAtoms, classifyBudget, fitOptional, renderAtom as renderAtomForAccounting, BudgetOverflowError } from "./budget.ts";
