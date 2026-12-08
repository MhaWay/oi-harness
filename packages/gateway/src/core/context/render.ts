// OI - core/context: render. Presentation only; deterministic; no retrieval logic here.
// A-002: renderAtom is the SINGLE serialization shared by presentation and token accounting.

import type { ContextAtom, ContextView } from "./types.ts";
import type { Decision } from "./types.ts";

export function renderView(view: ContextView): string {
  if (view.atoms.length === 0) return "";
  return view.atoms.map((a) => renderAtom(a)).join("\n\n");
}

// Deterministic, stable rendering. The decision argument is accepted for forward
// compatibility (e.g. intent-aware ranking hints) but the current rendering is
// intent-independent so accounting and presentation stay in lockstep.
export function renderAtom(atom: ContextAtom, _decision?: Decision): string {
  const header = "[L" + atom.layer + " " + atom.kind + " " + atom.id + "]";
  const payload = typeof atom.payload === "string" ? atom.payload : JSON.stringify(atom.payload);
  return header + "\n" + payload;
}
