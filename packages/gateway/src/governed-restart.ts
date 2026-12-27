// WC07 — Governed restart and recovery.
//
// The launcher remains responsible for the process lifecycle. This module
// decides WHEN a restart is permitted, WHICH strategy a configuration change
// requires, and provides recovery + restart-loop protection. It NEVER
// restarts the process itself: the actual restart is delegated to an injected
// seam (ABSENT => decision-only, fail-closed).
//
// Selective restart (REV-G-001-81 ALPHA-WC03):
//   name/preference change     -> immediate (no restart)
//   model change               -> provider reload (when supported)
//   permission change          -> live re-evaluation (no restart)
//   constructor-read config     -> Gateway restart
//   application runtime update -> launcher restart
//   operating system           -> NEVER automatic
//
// Pre-restart verification: no incompatible in-flight effects; journal/B-003
// state consistent; persistence complete; ownership/restore lock held;
// recovery possible; no concurrent restart. On failure: prevent a restart
// loop + provide a recovery mode. "Configurazione completata" is reported by
// the caller ONLY after the restart check succeeds and the new state is
// verified.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

/** Module version. */
export const WC07_VERSION = 1;

/** The kinds of configuration change that may require a restart. */
export type ConfigChangeKind =
  | "name_preferences"
  | "model"
  | "permissions"
  | "constructor_config"
  | "runtime_update"
  | "operating_system";

/** The restart strategy a change requires (selective restart). */
export type RestartStrategy =
  | "immediate" // apply now, no restart
  | "provider_reload" // reload the model provider when supported
  | "live_reeval" // live permission re-evaluation, no restart
  | "gateway_restart" // the Gateway reads this in its constructor
  | "launcher_restart" // the application runtime update
  | "never_automatic"; // the operating system: the launcher owns the lifecycle

/** Classify a configuration change into its restart strategy. Pure and
 *  deterministic; an unknown kind is treated as never_automatic (fail-closed). */
export function classifyRestart(changeKind: ConfigChangeKind): RestartStrategy {
  switch (changeKind) {
    case "name_preferences":
      return "immediate";
    case "model":
      return "provider_reload";
    case "permissions":
      return "live_reeval";
    case "constructor_config":
      return "gateway_restart";
    case "runtime_update":
      return "launcher_restart";
    case "operating_system":
      return "never_automatic";
    default:
      return "never_automatic";
  }
}

/** The host-verified state a restart is checked against. */
export interface PreRestartState {
  inFlightEffectsIncompatible: boolean; // an incompatible effect is in flight
  journalConsistent: boolean; // the journal / B-003 state is consistent
  persistenceComplete: boolean; // the configuration persistence completed
  ownershipRestored: boolean; // ownership + the restore lock are held
  recoveryPossible: boolean; // a recovery path exists
  concurrentRestart: boolean; // another restart is already under way
}

export interface PreRestartCheck {
  safe: boolean;
  blockers: string[];
}

/** Verify the pre-restart conditions. Fail-closed: any unmet condition is an
 *  explicit blocker; the restart is only safe when there are none. */
export function preRestartCheck(state: PreRestartState): PreRestartCheck {
  const blockers: string[] = [];
  if (state.inFlightEffectsIncompatible) blockers.push("effetti in corso incompatibili");
  if (!state.journalConsistent) blockers.push("stato journal/B-003 non consistente");
  if (!state.persistenceComplete) blockers.push("persistenza non completata");
  if (!state.ownershipRestored) blockers.push("ownership/restore lock non ripristinati");
  if (!state.recoveryPossible) blockers.push("recovery non possibile");
  if (state.concurrentRestart) blockers.push("riavvio concorrente in corso");
  return { safe: blockers.length === 0, blockers };
}

/** The restart seam: the launcher / Gateway performs the actual restart.
 *  ABSENT => decision-only (fail-closed: it never pretends to have restarted).
 *  WC-BC23: the seam MAY be asynchronous — the launcher performs a governed
 *  stop (resource release) BEFORE the successor is spawned, and may verify
 *  the successor's health before reporting the restart as complete. A bare
 *  synchronous spawn+exit is never acceptable: the successor could find the
 *  port / dataDir / ownership still occupied. */
export type RestartFn =
  | ((strategy: RestartStrategy) => { ok: boolean; reason?: string })
  | ((strategy: RestartStrategy) => Promise<{ ok: boolean; reason?: string }>);

/** WC-BC23: the lifecycle phases of a governed restart, reported EXPLICITLY
 *  and NEVER conflated. A restart result distinguishes:
 *  - changeApplied: the configuration change was applied (governed apply);
 *  - restartRequired: the change requires a process restart (the strategy is
 *    not an immediate / live strategy);
 *  - restartStarted: the restart seam was invoked (the successor is being
 *    started) — this is NOT "the gateway is reachable again";
 *  - gatewayReachableAgain: the restarted gateway is reachable / healthy
 *    again, reported ONLY after a real health verification;
 *  - configurationOperationallyVerified: the configuration is verified
 *    operational through the restarted gateway.
 *  The last two are reported true ONLY by a launcher that performed the
 *  health verification; a decision-only or unverified path reports false. */
export interface RestartPhases {
  changeApplied: boolean;
  restartRequired: boolean;
  restartStarted: boolean;
  gatewayReachableAgain: boolean;
  configurationOperationallyVerified: boolean;
}

export interface RestartResult {
  ok: boolean;
  /** The classified strategy (present whenever classification ran). */
  strategy?: RestartStrategy;
  code?: string;
  reason?: string;
  /** WC-BC23: the lifecycle phases reached (present when classification ran). */
  phases?: RestartPhases;
}

export interface GovernedRestarterOptions {
  /** The maximum restarts permitted within the window (default 3). */
  maxRestarts?: number;
  /** The loop-detection window in milliseconds (default 60000). */
  windowMs?: number;
  now?: () => number;
  seam?: RestartFn;
}

/** A governed restarter with restart-loop protection and a recovery mode.
 *  Fail-closed throughout: it never performs an unsafe, unpermitted, or
 *  looping restart, and it never restarts the process itself. */
export class GovernedRestarter {
  #restartTimes: number[] = [];
  #recoveryMode = false;
  #maxRestarts: number;
  #windowMs: number;
  #now: () => number;
  #seam?: RestartFn;

  constructor(opts: GovernedRestarterOptions = {}) {
    this.#maxRestarts = opts.maxRestarts ?? 3;
    this.#windowMs = opts.windowMs ?? 60000;
    this.#now = opts.now ?? (() => 0);
    this.#seam = opts.seam;
  }

  /** Perform a governed restart for a configuration change. Fail-closed:
   *  recovery mode, never_automatic, failed pre-checks, an absent seam, or a
   *  restart loop are all refused. The actual restart is delegated to the
   *  seam; a failed restart enters recovery mode (it never loops). */
  async performRestart(changeKind: ConfigChangeKind, state: PreRestartState): Promise<RestartResult> {
    // Recovery mode refuses every restart until it is explicitly left.
    if (this.#recoveryMode) {
      return { ok: false, code: "recovery_mode", reason: "modalità di recupero attiva; riavvio rifiutato." };
    }
    // Classify the change into its restart strategy.
    const strategy = classifyRestart(changeKind);
    // The operating system is NEVER restarted automatically.
    if (strategy === "never_automatic") {
      return { ok: false, strategy, code: "never_automatic", reason: "il riavvio del sistema operativo non è mai automatico." };
    }
    // Pre-restart verification (fail-closed on any blocker).
    const check = preRestartCheck(state);
    if (!check.safe) {
      return { ok: false, strategy, code: "precondition_failed", reason: check.blockers.join("; ") };
    }
    // An absent seam means decision-only: the restart is NOT performed.
    if (!this.#seam) {
      return { ok: false, strategy, code: "no_seam", reason: "decisione presa; nessun seam di riavvio disponibile." };
    }
    // Restart-loop protection: drop stale attempts, then refuse a loop.
    const now = this.#now();
    this.#restartTimes = this.#restartTimes.filter((t) => now - t < this.#windowMs);
    if (this.#restartTimes.length >= this.#maxRestarts) {
      this.#recoveryMode = true;
      return { ok: false, strategy, code: "restart_loop", reason: "troppo riavvii ravvicinati; modalità di recupero attivata." };
    }
    this.#restartTimes.push(now);
    // WC-BC23: the phases are reported EXPLICITLY. A process restart is
    // required only for the gateway/launcher strategies (the immediate /
    // live strategies are already effective — no process restart).
    const restartRequired = strategy === "gateway_restart" || strategy === "launcher_restart";
    // Delegate the actual restart to the seam (MAY be async: the launcher
    // performs a governed stop -> resource release -> start -> health).
    const result = await this.#seam(strategy);
    if (!result.ok) {
      // A failed restart enters recovery mode (it never loops).
      this.#recoveryMode = true;
      return {
        ok: false,
        strategy,
        code: "restart_failed",
        reason: result.reason ?? "riavvio fallito.",
        phases: { changeApplied: true, restartRequired, restartStarted: false, gatewayReachableAgain: false, configurationOperationallyVerified: false },
      };
    }
    // The seam succeeded. restartStarted is true (the successor is being
    // started); gatewayReachableAgain / configurationOperationallyVerified
    // are reported true ONLY by a launcher that verified the successor's
    // health — a decision-only or unverified seam leaves them false.
    return {
      ok: true,
      strategy,
      phases: { changeApplied: true, restartRequired, restartStarted: true, gatewayReachableAgain: false, configurationOperationallyVerified: false },
    };
  }

  /** Enter recovery mode (subsequent restarts are refused). */
  enterRecoveryMode(): void {
    this.#recoveryMode = true;
  }

  /** Whether recovery mode is active. */
  isRecoveryMode(): boolean {
    return this.#recoveryMode;
  }

  /** Leave recovery mode and clear the restart history. */
  exitRecoveryMode(): void {
    this.#recoveryMode = false;
    this.#restartTimes = [];
  }
}
