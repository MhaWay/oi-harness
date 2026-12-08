// OI - core/context: atom factory. CTX-04: privileged atoms (grant, identity) can only be
// minted through this factory with an explicit trusted-origin marker. The context layer
// never grants authority; only the authorized adapter (Data Plane) may call the factory
// with privileged:true. Untrusted privileged atoms are rejected at construction time.

import type { ContextAtom, ContextKind, ContextLayer } from "./types.ts";
import { isPrivilegedKind } from "./types.ts";

export interface AtomSpec {
  id: string;
  layer: ContextLayer;
  kind: ContextKind;
  payload: unknown;
  origin: string;
  createdAt?: string; // ISO-8601; defaults to now
  expiresAt?: string;
}

export interface AtomFactory {
  // Mint an atom. For privileged kinds the factory requires an explicit trust token
  // that only the authorized adapter path can hold; without it the atom is rejected.
  mint(spec: AtomSpec, trust?: { authorized: true }): ContextAtom;
  // Verify that an existing atom's origin is allowed for its kind (used by the compiler).
  isTrusted(atom: ContextAtom): boolean;
}

export interface AtomFactoryOptions {
  // The origin ids this factory trusts to mint privileged kinds. In production this is
  // the Data Plane adapter's origin; tests may inject their own.
  privilegedOrigins: string[];
  now?: () => string;
}

export function createAtomFactory(opts: AtomFactoryOptions): AtomFactory {
  const now = opts.now ?? (() => new Date().toISOString());
  const trusted = new Set(opts.privilegedOrigins);

  return {
    mint(spec: AtomSpec, trust?: { authorized: true }): ContextAtom {
      if (isPrivilegedKind(spec.kind)) {
        // CTX-04: privileged kinds require BOTH a trusted origin AND the explicit trust flag.
        if (!trust || trust.authorized !== true) {
          throw new Error(
            "atom-factory: privileged kind '" + spec.kind + "' requires an authorized trust token (CTX-04)",
          );
        }
        if (!trusted.has(spec.origin)) {
          throw new Error(
            "atom-factory: origin '" + spec.origin + "' is not authorized to mint kind '" + spec.kind + "' (CTX-04)",
          );
        }
      }
      return {
        id: spec.id,
        layer: spec.layer,
        kind: spec.kind,
        payload: spec.payload,
        temporal: {
          createdAt: spec.createdAt ?? now(),
          ...(spec.expiresAt ? { expiresAt: spec.expiresAt } : {}),
        },
        origin: spec.origin,
      };
    },
    isTrusted(atom: ContextAtom): boolean {
      if (!isPrivilegedKind(atom.kind)) return true; // non-privileged atoms are always allowed
      return trusted.has(atom.origin);
    },
  };
}
