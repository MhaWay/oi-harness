// WC08 — Wizard RPC surface: exposes the WizardService (the WC08 integration
// layer over WC01–WC07) through the gateway's EXISTING rpc path
// (RpcRouter.set / #callScoped), and provides the versioned config store the
// governed apply persists through.
//
// This is NOT a second implementation: it reuses the consolidated WizardService
// and the core atomicWrite persistence primitive. The surface is additive —
// registering these methods never alters an existing method's behaviour.
//
// Seam discipline: the config store is versioned (CAS). A stale expectedVersion
// is refused (version_conflict); a failed atomic write is refused
// (persist_failed). The WizardService itself fails CLOSED when a dependency is
// absent, so a proposal can never be applied without a real persistence seam.

import { atomicWrite, type RpcRouter } from "@o-harness/core";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { WizardService } from "./wizard-service.ts";
import type { ConfigOp } from "./config-tools.ts";
import type { ConfigState, PersistFn } from "./config-apply.ts";

/** The operation kinds the configuration session may propose. Forbidden kinds
 *  (shell, read_credentials, elevate_owner, …) are refused unconditionally by
 *  the WC05 ceiling regardless of this set. */
const WIZARD_OP_KINDS: readonly string[] = [
  "enable_capability",
  "disable_capability",
  "select_model",
  "set_working_directory",
];

/** A versioned, file-backed configuration store for the governed apply.
 *  Mirrors the gateway's own persistence discipline (atomicWrite + 0o600 under
 *  a 0o700 directory). The apply ALWAYS re-reads this state (WC06) — the store
 *  never trusts a preview's snapshot. */
export class WizardConfigStore {
  #file: string;
  #state: ConfigState;

  constructor(dataDir: string) {
    this.#file = join(dataDir, "wizard", "config.json");
    this.#state = this.#load();
  }

  #load(): ConfigState {
    try {
      if (existsSync(this.#file)) {
        const raw = JSON.parse(readFileSync(this.#file, "utf8")) as unknown;
        if (
          raw &&
          typeof raw === "object" &&
          typeof (raw as ConfigState).version === "number" &&
          Array.isArray((raw as ConfigState).appliedOps)
        ) {
          return {
            version: (raw as ConfigState).version,
            appliedOps: (raw as ConfigState).appliedOps as ConfigOp[],
          };
        }
      }
    } catch {
      /* fail-closed: an unreadable/corrupt store starts from the initial state */
    }
    return { version: 0, appliedOps: [] };
  }

  /** Read the current authoritative state (fresh copies; no external mutation). */
  read(): ConfigState {
    return {
      version: this.#state.version,
      appliedOps: this.#state.appliedOps.map((o) => ({ ...o })),
    };
  }

  /** The CAS persistence seam. A stale expectedVersion is refused; a failed
   *  atomic write is refused (the in-memory state is never advanced). */
  persist: PersistFn = (ops, expectedVersion) => {
    if (expectedVersion !== this.#state.version) {
      return { ok: false, code: "version_conflict", reason: "la configurazione è cambiata dopo l'anteprima" };
    }
    const next: ConfigState = { version: expectedVersion + 1, appliedOps: ops.map((o) => ({ ...o })) };
    try {
      mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
      atomicWrite(this.#file, JSON.stringify(next, null, 2), 0o600);
    } catch (err) {
      return { ok: false, code: "persist_failed", reason: String(err instanceof Error ? err.message : err) };
    }
    this.#state = next;
    return { ok: true, version: next.version };
  };
}

/** The Wizard Chat backend surface, exposed through the gateway's existing
 *  rpc path. Every method delegates to the consolidated WizardService — this
 *  function only wires the surface; it adds no governance logic of its own.
 *
 *  Read-side methods (render/handleTurn/discover/capabilities) are pure.
 *  Write-side methods (propose/preview/apply/restart) fail CLOSED through the
 *  WizardService's injected dependencies: without a real config store or a
 *  ceiling they refuse rather than act. */
export function attachWizard(rpc: RpcRouter, dataDir: string): void {
  const store = new WizardConfigStore(dataDir);
  // The conversation service is held by reference so `wizard.reset` can start a
  // FRESH session while the versioned config store (applied configuration) is
  // preserved. Handlers read `service` at call time, so a reset is picked up by
  // every subsequent call without re-registering the surface.
  const makeService = (): WizardService =>
    new WizardService({
      env: {
        workingDir: dataDir,
        workingDirWritable: true,
        modelAlreadyConfigured: false,
        restartPossible: true,
        now: Date.now(),
      },
      authorityCeiling: {
        operatorAuthorityKinds: new Set(WIZARD_OP_KINDS),
        grantedPermissions: new Set<string>(),
        sessionAllowedKinds: new Set(WIZARD_OP_KINDS),
      },
      readConfigState: () => store.read(),
      persistConfig: store.persist,
    });
  let service = makeService();

  rpc.set("wizard.render", () => service.render());
  rpc.set("wizard.handleTurn", async (p) => service.handleTurn(p?.input ?? null));
  rpc.set("wizard.discover", (p) => service.discoverProviders(p ?? {}));
  rpc.set("wizard.capabilities", () => service.getCapabilities());
  rpc.set("wizard.propose", (p) => service.proposeConfig(Array.isArray(p?.ops) ? p.ops : []));
  rpc.set("wizard.preview", (p) => service.previewConfig(p?.proposal));
  rpc.set("wizard.apply", (p) => service.applyConfig(p?.proposal, p?.preview));
  rpc.set("wizard.restart", (p) => service.restart(p?.changeKind, p?.preState));
  // Restart the conversational setup from the beginning. The applied
  // configuration store is intentionally preserved (revocation lives in the
  // governed surface, not here); only the conversation session is fresh.
  rpc.set("wizard.reset", () => {
    service = makeService();
    return service.render();
  });
}
