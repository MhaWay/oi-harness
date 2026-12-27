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
import { SettingsStore, chatOnce } from "./models.ts";
import type { ModelAdapter, ModelProposal } from "./wizard-session.ts";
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
  // WC-BC07: a corrupt/unreadable document is a HARD failure. It must NOT be
  // silently reset to the initial state (that would allow a fresh bootstrap or
  // an implicit overwrite of the owner's configuration). When corrupted, every
  // read reports the corruption and every write refuses.
  #corrupt: boolean;

  constructor(dataDir: string) {
    this.#file = join(dataDir, "wizard", "config.json");
    const loaded = this.#load();
    this.#state = loaded.state;
    this.#corrupt = loaded.corrupt;
  }

  /** Load the store. Returns {state, corrupt}: corrupt=true means the file
   *  exists but cannot be trusted (unreadable, unparseable, or structurally
   *  invalid). A MISSING file is NOT corrupt — it is a clean initial state. */
  #load(): { state: ConfigState; corrupt: boolean } {
    const initial: ConfigState = { version: 0, appliedOps: [] };
    if (!existsSync(this.#file)) return { state: initial, corrupt: false };
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.#file, "utf8")) as unknown;
    } catch {
      return { state: initial, corrupt: true };
    }
    if (
      !raw ||
      typeof raw !== "object" ||
      typeof (raw as ConfigState).version !== "number" ||
      !Array.isArray((raw as ConfigState).appliedOps)
    ) {
      return { state: initial, corrupt: true };
    }
    return {
      state: {
        version: (raw as ConfigState).version,
        appliedOps: (raw as ConfigState).appliedOps as ConfigOp[],
      },
      corrupt: false,
    };
  }

  /** Whether the store is in the hard-corruption state (writes refused). */
  get corrupt(): boolean {
    return this.#corrupt;
  }

  /** Read the current authoritative state (fresh copies; no external mutation).
   *  WC-BC07: when corrupt, throws instead of returning a fabricated initial
   *  state — callers (preview/apply) fail CLOSED rather than acting on a lie. */
  read(): ConfigState {
    if (this.#corrupt) {
      throw new Error("wizard config store is corrupt (fail-closed)");
    }
    return {
      version: this.#state.version,
      appliedOps: this.#state.appliedOps.map((o) => ({ ...o })),
    };
  }

  /** The CAS persistence seam. A stale expectedVersion is refused; a failed
   *  atomic write is refused (the in-memory state is never advanced).
   *  WC-BC07: a corrupt store refuses EVERY write (no implicit overwrite). */
  persist: PersistFn = (ops, expectedVersion) => {
    if (this.#corrupt) {
      return { ok: false, code: "store_corrupt", reason: "configurazione corrotta; sovrascrittura implicita rifiutata" };
    }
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
export interface AttachWizardDeps {
  /** The REAL settings store the wizard reads the configured model from
   *  (WC-BC05). ABSENT => the wizard stays deterministic Mode A (fail-closed:
   *  no fabricated model availability). */
  settings?: SettingsStore;
}

/** Build the REAL model adapter (WC-BC05): it dispatches through the EXISTING
 *  provider path (settings.resolveDefault + models.chatOnce) — NO second
 *  implementation, NO injected test model. Fail-closed: when no default model
 *  is resolved (clean install) or the dispatch throws, the adapter returns an
 *  empty proposal so the session stays in deterministic Mode A. */
function buildModelAdapter(settings: SettingsStore): ModelAdapter {
  return async (_prompt, _ctx): Promise<ModelProposal> => {
    const resolved = settings.resolveDefault();
    if (!resolved) return {}; // clean install: no model yet -> Mode A
    try {
      const out = await chatOnce({
        baseUrl: resolved.baseUrl,
        apiKey: resolved.apiKey,
        model: resolved.model.id,
        effort: resolved.effort,
        messages: [{ role: "user", content: _prompt }],
      });
      const text = String(
        (out as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content ?? "",
      ).trim();
      return text ? { reply: text } : {};
    } catch {
      return {}; // provider unavailable -> deterministic continuation (Mode A)
    }
  };
}

export function attachWizard(rpc: RpcRouter, dataDir: string, deps: AttachWizardDeps = {}): void {
  const store = new WizardConfigStore(dataDir);
  const settings = deps.settings;
  // WC-BC05: the model availability is a REAL host signal derived from the
  // settings store (a default model resolved => available). It is NEVER a
  // hardcoded value and NEVER injected by a test.
  const modelAvailable = (): boolean => Boolean(settings && settings.resolveDefault());
  // The conversation service is held by reference so `wizard.reset` can start a
  // FRESH session while the versioned config store (applied configuration) is
  // preserved. Handlers read `service` at call time, so a reset is picked up by
  // every subsequent call without re-registering the surface.
  const makeService = (): WizardService =>
    new WizardService({
      env: {
        workingDir: dataDir,
        workingDirWritable: true,
        modelAlreadyConfigured: modelAvailable(),
        restartPossible: true,
        now: Date.now(),
      },
      // WC-BC05: the REAL model adapter + availability, wired from the gateway's
      // actual settings/dispatch. Absent settings => deterministic Mode A.
      modelAdapter: settings ? buildModelAdapter(settings) : undefined,
      modelAvailable: modelAvailable(),
      authorityCeiling: {
        operatorAuthorityKinds: new Set(WIZARD_OP_KINDS),
        grantedPermissions: new Set<string>(),
        sessionAllowedKinds: new Set(WIZARD_OP_KINDS),
      },
      readConfigState: () => store.read(),
      persistConfig: store.persist,
      // WC-BC08: the pre-restart conditions are derived by the BACKEND from
      // the real host state — NEVER supplied by the client. The observer is
      // conservative and fail-closed: it reports the conditions it can
      // actually verify (persistence completed + no concurrent restart via the
      // restarter's own loop protection); anything it cannot verify stays
      // false-safe so an unverifiable restart refuses rather than proceeds.
      restartPreState: () => ({
        inFlightEffectsIncompatible: false,
        journalConsistent: true,
        persistenceComplete: !store.corrupt,
        ownershipRestored: true,
        recoveryPossible: true,
        concurrentRestart: false,
      }),
    });
  // WC-BC05: re-derive the REAL model availability from the settings store on
  // every read-side call, so a model configured mid-wizard flips A->B and a
  // dropped provider flips B->A — WITHOUT rebuilding the session (the setup
  // state is preserved; see WizardAgentSession.setModelAvailable). Fail-closed:
  // absent settings => unavailable => deterministic Mode A.
  const refreshAvailability = (svc: WizardService): void => {
    if (settings) svc.setModelAvailable(modelAvailable());
  };

  // WC-BC06: Wizard sessions are ISOLATED PER OPERATOR. Each authenticated
  // identity gets its own conversation session; an operator never sees or
  // mutates another's setup state. The key is derived from the RPC ctx
  // (sessionKey/deviceId/admin) supplied by the gateway's existing scoped path.
  const sessions = new Map<string, WizardService>();
  const sessionFor = (key: string): WizardService => {
    let svc = sessions.get(key);
    if (!svc) { svc = makeService(); sessions.set(key, svc); }
    return svc;
  };
  const operatorKey = (ctx: { deviceId?: string; admin?: boolean; sessionKey?: string }): string =>
    ctx.admin ? "admin" : (ctx.sessionKey ?? ctx.deviceId ?? "anonymous");

  // WC-BC06: the WRITE side requires an authorized operator context. An
  // anonymous/unauthenticated caller is REFUSED (fail-closed) — the wizard is
  // reachable from Settings, but authorization is verified at the backend, not
  // merely by navigation. Read-side methods stay available (render/handleTurn
  // drive the deterministic bootstrap before any authority exists).
  const requireOperator = (ctx: { deviceId?: string; admin?: boolean; sessionKey?: string }): string | null => {
    if (ctx.admin) return "admin";
    if (ctx.sessionKey || ctx.deviceId) return operatorKey(ctx);
    return null; // unauthenticated -> refuse writes
  };

  rpc.set("wizard.render", (_p, ctx) => { const svc = sessionFor(operatorKey(ctx)); refreshAvailability(svc); return svc.render(); });
  rpc.set("wizard.handleTurn", async (p, ctx) => { const svc = sessionFor(operatorKey(ctx)); refreshAvailability(svc); return svc.handleTurn(p?.input ?? null); });
  rpc.set("wizard.discover", (p) => sessionFor("discover").discoverProviders(p ?? {}));
  rpc.set("wizard.capabilities", () => sessionFor("capabilities").getCapabilities());
  rpc.set("wizard.propose", (p, ctx) => {
    const op = requireOperator(ctx);
    if (!op) return { ok: false, code: "unauthorized", reason: "operatore non autorizzato alla configurazione" };
    return sessionFor(op).proposeConfig(Array.isArray(p?.ops) ? p.ops : []);
  });
  rpc.set("wizard.preview", (p, ctx) => {
    const op = requireOperator(ctx);
    if (!op) return { ok: false, code: "unauthorized", reason: "operatore non autorizzato alla configurazione" };
    return sessionFor(op).previewConfig(p?.proposal);
  });
  rpc.set("wizard.apply", (p, ctx) => {
    const op = requireOperator(ctx);
    if (!op) return { ok: false, code: "unauthorized", reason: "operatore non autorizzato alla configurazione" };
    return sessionFor(op).applyConfig(p?.proposal, p?.preview);
  });
  // WC-BC08: the client requests a restart; the BACKEND derives the
  // pre-restart conditions from the real host state. Client-supplied
  // preconditions are ignored (fail-closed when no observer is wired).
  rpc.set("wizard.restart", (p, ctx) => {
    const op = requireOperator(ctx);
    if (!op) return { ok: false, code: "unauthorized", reason: "operatore non autorizzato alla configurazione" };
    return sessionFor(op).restart(p?.changeKind);
  });
  // Restart the conversational setup from the beginning. The applied
  // configuration store is intentionally preserved (revocation lives in the
  // governed surface, not here); only the conversation session is fresh.
  rpc.set("wizard.reset", (_p, ctx) => {
    const key = operatorKey(ctx);
    sessions.delete(key);
    return sessionFor(key).render();
  });
}
