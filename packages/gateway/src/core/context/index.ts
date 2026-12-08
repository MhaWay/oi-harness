// OI - core/context: public surface. The loop imports ONLY from here.

export * from "./types.ts";
export { compile, type CompileOptions } from "./compiler.ts";
export { renderView, renderAtom } from "./render.ts";
export { isMandatory, liveAtoms, classifyBudget, fitOptional, estimateAtomCost, estimateFullText, BudgetOverflowError } from "./budget.ts";
export { createAtomFactory, type AtomFactory, type AtomFactoryOptions, type AtomSpec } from "./atom-factory.ts";
