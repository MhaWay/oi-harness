// OI - core/context: render. Presentation only; deterministic; no retrieval logic here.

import type { ContextAtom, ContextView } from "./types.ts";

export function renderView(view: ContextView): string {
  if (view.status !== "OK") {
    return "[context unavailable: " + view.status + "] " + view.errors.join("; ");
  }
  return view.atoms.map((a) => renderAtom(a)).join("\n\n");
}

export function renderAtom(atom: ContextAtom): string {
  const header = "[L" + atom.layer + " " + atom.kind + " " + atom.id + "]";
  const payload = typeof atom.payload === "string" ? atom.payload : JSON.stringify(atom.payload);
  return header + "\n" + payload;
}
