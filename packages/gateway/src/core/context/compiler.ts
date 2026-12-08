// OI - core/context: compiler. The ONLY public entry is compile(decision, budget).
// RFC-0001: the loop never sees retrieval/compression/ranking. Fail-closed: CTX-01/CTX-04.
// A-002 rev-02: P0 fixes — source allowedKinds enforced against trusted config,
// exact token accounting on full serialized text, uncertain effects not handled here
// (that is loop territory), expired atoms declared as omissions, optional source
// failures recorded as warnings, ID collisions resolved explicitly, L1 > L2 priority.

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
  ContextKind,
} from "./types.ts";
import { isPrivilegedKind } from "./types.ts";
import { classifyBudget, fitOptional, isMandatory, liveAtoms, estimateFullText, estimateAtomCost, BudgetOverflowError } from "./budget.ts";
import { renderAtom } from "./render.ts";

export interface CompileOptions {
  sources: ContextSource[];
  memory?: MemoryPort;
  tokenizer: Tokenizer;
  dedupe?: boolean; // default true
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
  const warnings: string[] = [];

  // CTX-01: a mandatory source failure fails the compile closed.
  let mandatorySourceFailed = false;

  // Build a map of source id -> allowedKinds for P0-01 enforcement.
  // The compiler validates atom.kind against the SOURCE's allowedKinds config,
  // NOT against the atom's self-declared origin. This is the trusted composition root.
  const sourceAllowedKinds = new Map<string, readonly ContextKind[]>();
  for (const source of opts.sources) {
    sourceAllowedKinds.set(source.id, source.allowedKinds);
  }

  for (const source of opts.sources) {
    try {
      const atoms = await source.collect(decision);
      collected.push(...atoms);
    } catch (err) {
      const msg = "source " + source.id + ": " + (err instanceof Error ? err.message : String(err));
      if (source.mandatory) {
        // Mandatory source failure: fail closed.
        errors.push(msg);
        mandatorySourceFailed = true;
      } else {
        // P1: optional source failure is recorded as a warning, not a fatal error.
        warnings.push(msg);
      }
    }
  }

  if (opts.memory) {
    try {
      const atoms = await opts.memory.list(2, 100); // L2 knowledge sweep
      collected.push(...atoms);
    } catch (err) {
      warnings.push("memory.list: " + (err instanceof Error ? err.message : String(err)));
    }
  }

  if (mandatorySourceFailed) {
    return fail("SOURCE_FAILURE", errors, omissions);
  }

  // P1: expired atoms are dropped AND declared as omissions (CTX-03).
  const nowMs = Date.parse(decision.now);
  const live: ContextAtom[] = [];
  for (const atom of collected) {
    if (Number.isFinite(nowMs) && atom.temporal.expiresAt) {
      const exp = Date.parse(atom.temporal.expiresAt);
      if (Number.isFinite(exp) && exp <= nowMs) {
        omissions.push({ atomId: atom.id, reason: "expired" });
        continue;
      }
    }
    live.push(atom);
  }

  // P0-01: validate each atom's kind against the SOURCE's allowedKinds config.
  // The source id is tracked by the atom's origin field (set by the source adapter).
  // We look up the source config by origin and check if the atom's kind is allowed.
  // If an atom's origin doesn't match any known source, it's rejected (unauthorized).
  // MemoryPort atoms (origin "memory") are checked against a default: no privileged kinds.
  const accepted: ContextAtom[] = [];
  for (const atom of live) {
    const allowed = sourceAllowedKinds.get(atom.origin);
    if (allowed === undefined) {
      // Atom from an unknown source (e.g. MemoryPort). Apply conservative default:
      // MemoryPort can NEVER produce privileged atoms (P0-01: "MemoryPort non può mai
      // produrre atom privilegiati validi").
      if (isPrivilegedKind(atom.kind)) {
        omissions.push({ atomId: atom.id, reason: "unauthorized_kind", detail: "privileged kind from unknown source" });
        errors.push("unauthorized kind: " + atom.id + " (origin " + atom.origin + ", kind " + atom.kind + ")");
        continue;
      }
      accepted.push(atom);
      continue;
    }
    // Check if the atom's kind is in the source's allowedKinds.
    if (!allowed.includes(atom.kind)) {
      omissions.push({ atomId: atom.id, reason: "unauthorized_kind", detail: "kind not in source allowedKinds" });
      errors.push("unauthorized kind: " + atom.id + " (source " + atom.origin + " not allowed to produce kind " + atom.kind + ")");
      continue;
    }
    accepted.push(atom);
  }

  if (errors.length > 0) {
    return fail("UNAUTHORIZED_KIND", errors, omissions);
  }

  // P1: ID collisions are resolved explicitly. If two atoms share the same id,
  // the first one (by insertion order) wins and the second is declared as a collision.
  // This is stricter than the previous "first-wins" implicit behavior.
  const seen = new Map<string, ContextAtom>();
  for (const atom of accepted) {
    if (opts.dedupe !== false && seen.has(atom.id)) {
      omissions.push({ atomId: atom.id, reason: "id_collision", detail: "duplicate id, first wins" });
      continue;
    }
    seen.set(atom.id, atom);
  }

  const mandatory: ContextAtom[] = [];
  const optional: ContextAtom[] = [];
  for (const atom of seen.values()) {
    (isMandatory(atom, decision) ? mandatory : optional).push(atom);
  }

  // requiredKinds validated by atom.kind ONLY (never by atom id).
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

  // P1: L1 over L2 priority. Sort by layer ascending (0, 1, 2), then by id for stability.
  // This ensures L1 atoms are never pushed out by L2 atoms when the budget is tight.
  const atoms = [...mandatory, ...keptOptional].sort((a, b) => {
    if (a.layer !== b.layer) return a.layer - b.layer;
    return a.id.localeCompare(b.id);
  });

  // P0-02: the accounting source of truth is the FULL rendered text, measured with
  // the same tokenizer that will be used downstream. This accounts for separators
  // and tokenizer non-additivity.
  const text = atoms.map((a) => renderAtom(a, decision)).join("\n\n");
  const tokensUsed = tokenizer.estimate(text);

  // P0-02: final verification — if the total exceeds budget, drop optional atoms
  // (starting from the last by layer/id) and re-verify. If mandatory alone exceeds,
  // that was already caught by classifyBudget above.
  if (tokensUsed > budget.maxTokens && keptOptional.length > 0) {
    // Drop optional atoms from the end (lowest priority by the sort above).
    let adjustedAtoms = [...atoms];
    while (adjustedAtoms.length > mandatory.length) {
      const candidate = adjustedAtoms[adjustedAtoms.length - 1];
      // Only drop if it's an optional atom (not mandatory).
      if (!isMandatory(candidate, decision)) {
        adjustedAtoms.pop();
        omissions.push({ atomId: candidate.id, reason: "budget", detail: "final verification drop" });
      } else {
        // Cannot drop mandatory; this should not happen (classifyBudget caught it).
        break;
      }
    }
    const adjText = adjustedAtoms.map((a) => renderAtom(a, decision)).join("\n\n");
    const adjTokens = tokenizer.estimate(adjText);
    if (adjTokens <= budget.maxTokens) {
      // Accept the adjusted view.
      const view: ContextView = {
        atoms: adjustedAtoms,
        text: adjText,
        tokensUsed: adjTokens,
        omissions,
        warnings,
      };
      return { ok: true, status: "OK", view };
    }
    // Still over budget after dropping all optionals: mandatory alone exceeds.
    return fail("BUDGET_EXCEEDED", errors.concat(["mandatory content exceeds budget after final verification"]), omissions);
  }

  const view: ContextView = {
    atoms,
    text,
    tokensUsed,
    omissions,
    warnings,
  };
  return { ok: true, status: "OK", view };
}
