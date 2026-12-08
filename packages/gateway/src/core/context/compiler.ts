// OI - core/context: compiler. The ONLY public entry is compile(decision, budget).
// RFC-0001: the loop never sees retrieval/compression/ranking. Fail-closed: CTX-01/CTX-04.
// A-002 rev-03:
//   P0-01 origin attributed at COLLECTION time from the source config (never trusted from
//          the atom's self-declared origin); MemoryPort absolute ban on privileged kinds.
//   P0-02 single budget loop: the ONLY success condition is that the full rendered text
//          respects the budget. No preliminary check can disagree with the final state.
//   P1: ID collision rejects mandatory/privileged atoms; canonical layer-first sort;
//          invalid timestamps fail closed; ContextView carries degraded + snapshotId.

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
import { isMandatory } from "./budget.ts";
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

// Deterministic snapshot id for a compiled view (P1). Dependency-free djb2 over the
// authoritative serialization plus the token count, so the same input always yields the
// same id and consumers can cache/detect stale views.
function snapshotId(text: string, tokensUsed: number): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  }
  return "snap-" + h.toString(16) + "-" + tokensUsed.toString(16);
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

  let mandatorySourceFailed = false;

  // P0-01: attribute origin AT COLLECTION TIME from the trusted source config.
  // The atom's self-declared origin is IGNORED and overwritten with source.id, so a
  // rogue source cannot impersonate a trusted origin (e.g. "data-plane") to smuggle a
  // privileged atom past validation.
  for (const source of opts.sources) {
    try {
      const atoms = await source.collect(decision);
      for (const atom of atoms) {
        // Validate the kind against the SOURCE's allowedKinds (trusted composition-root
        // config), NOT against the atom's claimed origin.
        if (!source.allowedKinds.includes(atom.kind)) {
          omissions.push({ atomId: atom.id, reason: "unauthorized_kind", detail: "kind not in source allowedKinds" });
          errors.push("unauthorized kind: " + atom.id + " (source " + source.id + " not allowed to produce kind " + atom.kind + ")");
          continue; // do not collect this atom
        }
        collected.push({ ...atom, origin: source.id });
      }
    } catch (err) {
      const msg = "source " + source.id + ": " + (err instanceof Error ? err.message : String(err));
      if (source.mandatory) {
        errors.push(msg);
        mandatorySourceFailed = true;
      } else {
        warnings.push(msg);
      }
    }
  }

  if (mandatorySourceFailed) {
    return fail("SOURCE_FAILURE", errors, omissions);
  }

  // P0-01: MemoryPort can NEVER produce privileged kinds. Checked unconditionally and
  // separately; never looked up in the source allowedKinds map.
  if (opts.memory) {
    try {
      const atoms = await opts.memory.list(2, 100);
      for (const atom of atoms) {
        if (isPrivilegedKind(atom.kind)) {
          omissions.push({ atomId: atom.id, reason: "unauthorized_kind", detail: "MemoryPort cannot produce privileged kinds" });
          errors.push("unauthorized kind: " + atom.id + " (MemoryPort cannot produce kind " + atom.kind + ")");
          continue;
        }
        collected.push({ ...atom, origin: "memory" });
      }
    } catch (err) {
      warnings.push("memory.list: " + (err instanceof Error ? err.message : String(err)));
    }
  }

  if (errors.length > 0) {
    return fail("UNAUTHORIZED_KIND", errors, omissions);
  }

  // F04: Invalid temporal configuration must error explicitly, not silently disable
  // the control. decision.now is required for expiry detection; if it is invalid,
  // the compile fails closed rather than treating all atoms as live.
  const nowMs = Date.parse(decision.now);
  if (!Number.isFinite(nowMs)) {
    return fail("INVALID_BUDGET", errors.concat(["decision.now is not a valid ISO-8601 timestamp: " + decision.now]), omissions);
  }

  // Expired atoms: drop AND declare. P1: an unparseable expiresAt fails closed (treated as
  // expired) so a malformed timestamp can never resurrect a dead atom.
  const live: ContextAtom[] = [];
  for (const atom of collected) {
    if (atom.temporal.expiresAt) {
      const exp = Date.parse(atom.temporal.expiresAt);
      if (!Number.isFinite(exp)) {
        omissions.push({ atomId: atom.id, reason: "expired", detail: "unparseable expiresAt (fail-closed)" });
        continue;
      }
      if (exp <= nowMs) {
        omissions.push({ atomId: atom.id, reason: "expired" });
        continue;
      }
    }
    live.push(atom);
  }

  // P1 + F02: ID collisions. Critical collision protection is UNCONDITIONAL — no
  // configuration flag can disable it. A collision involving a mandatory or privileged
  // atom is rejected outright (ID_COLLISION). A collision between two non-critical atoms
  // is first-wins and declared (unless dedupe is explicitly disabled, in which case
  // both atoms are kept but the collision is still declared).
  const seen = new Map<string, ContextAtom>();
  for (const atom of live) {
    if (seen.has(atom.id)) {
      const existing = seen.get(atom.id)!;
      const critical =
        isMandatory(existing, decision) || isMandatory(atom, decision) ||
        isPrivilegedKind(existing.kind) || isPrivilegedKind(atom.kind);
      if (critical) {
        // F02: Critical collision protection is unconditional — cannot be disabled.
        return fail("ID_COLLISION", errors.concat(["id collision on critical atom: " + atom.id]), omissions);
      }
      // Non-critical collision: declare it. If dedupe is disabled, keep both atoms.
      omissions.push({ atomId: atom.id, reason: "id_collision", detail: opts.dedupe === false ? "duplicate id kept (dedupe disabled)" : "duplicate id, first wins" });
      if (opts.dedupe !== false) {
        continue; // first wins when dedupe is enabled (default)
      }
    }
    seen.set(atom.id, atom);
  }

  // requiredKinds validated by atom.kind ONLY (a fabricated id can never satisfy a kind).
  for (const kind of decision.requiredKinds ?? []) {
    const present = Array.from(seen.values()).some((a) => a.kind === kind);
    if (!present) {
      return fail("MISSING_REQUIRED_KIND", errors.concat(["missing required kind: " + kind]), omissions);
    }
  }

  if (!Number.isInteger(budget.maxTokens) || budget.maxTokens < 0) {
    return fail("INVALID_BUDGET", errors.concat(["budget.maxTokens must be a non-negative integer"]), omissions);
  }

  // P0-02 + P1: canonical sort (layer ascending, then id) and a SINGLE budget loop.
  // The only way to return ok:true is that the full rendered text fits the budget.
  const sorted = Array.from(seen.values()).sort((a, b) => {
    if (a.layer !== b.layer) return a.layer - b.layer;
    return a.id.localeCompare(b.id);
  });

  let selected = [...sorted];
  while (true) {
    const text = selected.map((a) => renderAtom(a, decision)).join("\n\n");
    const tokensUsed = tokenizer.estimate(text);

    if (tokensUsed <= budget.maxTokens) {
      // F03: A compile is degraded if there were warnings OR if any atoms were
      // omitted due to budget constraints. A compile that drops 90% of memory to
      // fit the budget must be marked degraded, not just one with source failures.
      const hasBudgetOmissions = omissions.some(o => o.reason === "budget");
      const view: ContextView = {
        atoms: selected,
        text,
        tokensUsed,
        omissions,
        warnings,
        degraded: warnings.length > 0 || hasBudgetOmissions,
        snapshotId: snapshotId(text, tokensUsed),
      };
      return { ok: true, status: "OK", view };
    }

    // Over budget: remove the lowest-priority optional atom and re-measure. Mandatory
    // atoms are never removed. Priority: higher layer = lower priority; within a layer,
    // later ids go first (reverse of the canonical sort).
    let victimIdx = -1;
    for (let i = selected.length - 1; i >= 0; i--) {
      if (!isMandatory(selected[i], decision)) {
        victimIdx = i;
        break;
      }
    }
    if (victimIdx === -1) {
      return fail(
        "BUDGET_EXCEEDED",
        errors.concat(["mandatory content (" + tokensUsed + " tok) exceeds budget (" + budget.maxTokens + " tok)"]),
        omissions,
      );
    }
    const victim = selected[victimIdx];
    omissions.push({ atomId: victim.id, reason: "budget", detail: "removed to fit budget" });
    selected = selected.filter((_, i) => i !== victimIdx);
  }
}
