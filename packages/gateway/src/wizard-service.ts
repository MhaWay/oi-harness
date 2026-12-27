// WC08 — Wizard Service: the integration layer that wires the consolidated
// governance modules (WC01–WC07) behind a single backend surface the Wizard
// Chat UI consumes.
//
// It is NOT a second implementation: every operation DELEGATES to the
// consolidated module (capability-registry, wizard-session, provider-capability,
// config-tools, config-apply, governed-restart). The service adds only the
// composition + the injected seams.
//
// Seam discipline (mandatory): write-oriented operations (config propose /
// preview / apply, restart) take INJECTED dependencies. An ABSENT dependency
// fails CLOSED (the operation refuses; it never fabricates success and never
// touches the real configuration). Read-oriented operations (render, render
// step, discovery, capabilities) are pure and side-effect-free.

import {
  buildCapabilityRegistry,
  type CapabilityRuntimeInput,
  type CapabilityRegistry,
} from "./capability-registry.ts";
import {
  WizardAgentSession,
  type ModelAdapter,
} from "./wizard-session.ts";
import type {
  BootstrapEnvironment,
  WizardInput,
  WizardTurn,
  WizardMode,
} from "./wizard-bootstrap.ts";
import {
  discoverAndVerify,
  type DiscoveryInput,
  type DiscoveryResult,
} from "./provider-capability.ts";
import {
  computeAuthorityCeiling,
  ConfigProposalStore,
  type ConfigOp,
  type AuthorityCeilingInput,
  type AuthorityDecision,
  type ConfigProposal,
  type ConfigToolContext,
} from "./config-tools.ts";
import {
  previewGovernedApply,
  confirmAndApply,
  type ConfigApplyContext,
  type ConfigState,
  type GovernedPreview,
  type PreviewOutcome,
  type ApplyOutcome,
  type PersistFn,
} from "./config-apply.ts";
import {
  GovernedRestarter,
  classifyRestart,
  type ConfigChangeKind,
  type PreRestartState,
  type RestartResult,
  type RestartFn,
} from "./governed-restart.ts";

export const WIZARD_SERVICE_VERSION = 1;

/** The injected dependencies of the Wizard Service. Read-side dependencies
 *  are optional (discovery / capabilities degrade to empty-but-safe results);
 *  write-side dependencies are required for the corresponding operation and
 *  fail CLOSED when absent. */
export interface WizardServiceOptions {
  /** UI-BC05: the REAL local-device capability list for the folder-preview faculties. */
  localCapabilities?: () => string[];
  /** The bootstrap environment (WC02) the session runs over. */
  env: BootstrapEnvironment;
  /** The capability runtime input (WC01). ABSENT => an empty (safe) registry. */
  capabilityInput?: CapabilityRuntimeInput;
  /** The model adapter (WC03 Mode B). ABSENT => deterministic Mode A only. */
  modelAdapter?: ModelAdapter;
  /** Host model-availability signal (WC03). */
  modelAvailable?: boolean;
  /** The authority ceiling inputs (WC05/WC06). ABSENT => empty ceiling (deny). */
  authorityCeiling?: AuthorityCeilingInput;
  /** Reads the authoritative config state (WC06). ABSENT => preview/apply fail. */
  readConfigState?: () => ConfigState;
  /** The persistence seam (WC06). ABSENT => apply refuses (no_persistence). */
  persistConfig?: PersistFn;
  /** The restart seam (WC07). ABSENT => restart is decision-only. */
  restartSeam?: RestartFn;
  /** WC-BC12: the REAL provider probe seam used by discovery. ABSENT => the
   *  probe fails CLOSED unreachable (never fabricated reachability). PRESENT =>
   *  discovery probes the actual provider endpoint. */
  providerProbe?: import("./provider-capability.ts").ProviderProbe;
  /** WC-BC16: the CONSUMED-STATE sink. After a successful apply, a select_model
   *  operation is propagated here so the model actually becomes the resolvable
   *  default the ordinary chat consumes (not just a row in the wizard's own
   *  store). ABSENT => the apply records the op but the consumed state is NOT
   *  updated (the selection would not survive into ordinary use) — the apply
   *  still succeeds but the witness surfaces this. PRESENT => the selection is
   *  propagated; a failing sink FAILS the apply (fail-closed). */
  modelSink?: (input: { modelId: string; baseUrl?: string }) => { ok: boolean; code?: string; reason?: string };
  /** WC16 (REV-G-001-89): the CONSUMED-STATE sink for set_working_directory.
   *  After a successful apply the directory is propagated here so the runtime
   *  actually ENFORCES the authorized scope (the gateway's local-fs guard
   *  consumes Settings.workspaceDir). ABSENT => the apply records the op but
   *  the consumed scope is NOT updated. PRESENT => propagated; a failing sink
   *  FAILS the apply (fail-closed, compensated like the model projection). */
  workspaceSink?: (input: { dir: string }) => { ok: boolean; code?: string; reason?: string };
  /** Derives the REAL pre-restart state from the host (WC-BC08). The client
   *  NEVER supplies these conditions; an ABSENT observer fails CLOSED (the
   *  restart refuses rather than trusting client-asserted preconditions). */
  restartPreState?: () => PreRestartState;
  now?: () => number;
}

/** The result of proposing configuration operations through the ceiling. */
export interface ProposeResult {
  ok: boolean;
  proposal?: ConfigProposal;
  decision?: AuthorityDecision;
  code?: string;
  reason?: string;
}

/** The composed wizard backend. See the module header for the seam discipline. */
export class WizardService {
  #session: WizardAgentSession;
  #opts: WizardServiceOptions;
  #store: ConfigProposalStore;
  #restarter: GovernedRestarter;

  constructor(opts: WizardServiceOptions) {
    this.#opts = opts;
    this.#session = new WizardAgentSession({
      env: opts.env,
      modelAdapter: opts.modelAdapter,
      modelAvailable: opts.modelAvailable,
      now: opts.now,
      // UI-W08 (REV-G-001-91): the AUTHORITATIVE applied configuration (the
      // same governed record get_setup_status reports) lets a RE-OPENED wizard
      // present a contextual opening instead of the first-run welcome. ABSENT
      // reader => the seam is absent => first-run behaviour unchanged.
      appliedState: opts.readConfigState
        ? () => {
            try {
              const st = opts.readConfigState!();
              return st && Array.isArray(st.appliedOps)
                ? { version: st.version, appliedOps: st.appliedOps }
                : null;
            } catch {
              return null; // fail-closed: never fabricate applied state
            }
          }
        : undefined,
    });
    this.#store = new ConfigProposalStore(opts.now);
    this.#restarter = new GovernedRestarter({ seam: opts.restartSeam, now: opts.now });
  }

  /** The derived session mode (A = deterministic bootstrap, B = agentic). */
  get mode(): WizardMode {
    return this.#session.mode;
  }

  /** Read-only view of the setup state (the continuity anchor). */
  get state() {
    return this.#session.state;
  }

  // --- Session lifecycle (WC02/WC03) — pure / side-effect-free -------------

  /** (Re)present the current step without consuming input. */
  render(): WizardTurn {
    return this.#session.render();
  }

  /** Feed one user input into the session (Mode A deterministic; Mode B also
   *  records a model proposal that is NEVER applied). */
  handleTurn(input: WizardInput | null): Promise<WizardTurn> {
    return this.#session.handleTurn(input);
  }

  /** Model availability changed => A<->B transition (state preserved). */
  setModelAvailable(available: boolean): WizardMode {
    return this.#session.setModelAvailable(available);
  }

  /** WC-BC14: the most recent MODEL-DERIVED configuration plan (Mode B). ABSENT
   *  in Mode A / before any model proposal — the caller falls back to the
   *  deterministic plan. The browser never builds an authoritative admin plan. */
  get modelPlan(): Readonly<Record<string, unknown>> | undefined {
    return this.#session.modelPlan;
  }

  // --- Provider discovery + capability verification (WC04) — pure ----------

  /** Discover + verify providers/models. Fail-closed: an absent probe seam
   *  yields unreachable results (never fabricated reachability). WC-BC12: the
   *  REAL probe seam (when injected) probes the actual provider endpoint.
   *  WC-BC19: discovery is ASYNCHRONOUS end to end (discoverAndVerify awaits
   *  the real probe) — the declared return type is the Promise, never the
   *  resolved value. A synchronous declaration silently handed callers a
   *  Promise whose fields were undefined (the reachability confirmation was
   *  skipped while the client still received a correct result). */
  async discoverProviders(input: DiscoveryInput): Promise<DiscoveryResult> {
    return discoverAndVerify(input, this.#opts.providerProbe);
  }

  // --- Capability registry (WC01) — pure ----------------------------------

  /** The authoritative capability registry. ABSENT input => an empty, safe
   *  registry (fail-closed: nothing is reported operational). */
  getCapabilities(): CapabilityRegistry {
    return buildCapabilityRegistry(this.#opts.capabilityInput ?? { composed: {} });
  }

  /** WC-BC10: build a ConfigToolContext over THIS service's real registry +
   *  ceiling + proposal store, so the agentic model adapter dispatches tools
   *  through the SAME authority the governed flow uses (one source of truth).
   *  The ceiling falls back to an empty (deny-all) ceiling when absent — the
   *  tools then refuse rather than act (fail-closed). */
  toolContext(): ConfigToolContext {
    return {
      registry: this.getCapabilities(),
      ceiling: this.#opts.authorityCeiling ?? {
        operatorAuthorityKinds: new Set<string>(),
        grantedPermissions: new Set<string>(),
        sessionAllowedKinds: new Set<string>(),
      },
      store: this.#store,
      // WC16: the RECALL surface reads the SAME authoritative record the
      // governed apply writes (one source of truth).
      applied: this.#opts.readConfigState,
    };
  }

  // --- Governed configuration flow (WC05 + WC06) — seam-gated, fail-closed --

  /** Build the governed apply context from the injected dependencies. An
   *  ABSENT reader throws (=> WC06 state_unreadable); an ABSENT ceiling is an
   *  empty (deny-all) ceiling; an ABSENT persist seam => WC06 no_persistence.
   *  Every absence fails CLOSED. */
  #applyContext(): ConfigApplyContext {
    return {
      readState: this.#opts.readConfigState ?? (() => {
        throw new Error("config state reader unavailable (fail-closed)");
      }),
      ceiling: this.#opts.authorityCeiling ?? {
        operatorAuthorityKinds: new Set<string>(),
        grantedPermissions: new Set<string>(),
        sessionAllowedKinds: new Set<string>(),
      },
      persist: this.#opts.persistConfig,
      localCapabilities: this.#opts.localCapabilities,
    };
  }

  /** Propose configuration operations through the authority ceiling (WC05).
   *  Only the operations that pass the ceiling are recorded; denied ones stay
   *  denied (fail-closed). ABSENT ceiling => refusal (no_ceiling). */
  proposeConfig(ops: ConfigOp[]): ProposeResult {
    if (!this.#opts.authorityCeiling) {
      return { ok: false, code: "no_ceiling", reason: "authority ceiling unavailable (fail-closed)" };
    }
    const decision = computeAuthorityCeiling(ops, this.#opts.authorityCeiling);
    const proposal = this.#store.create(ops, decision);
    return { ok: true, proposal, decision };
  }

  /** Side-effect-free governed preview (WC06). Reads the state, computes the
   *  canonical identity + the would-be denials; writes nothing. */
  previewConfig(proposal: ConfigProposal): PreviewOutcome {
    return previewGovernedApply(this.#applyContext(), proposal);
  }

  /** Governed apply (WC06): re-reviews authority at apply time, applies under
   *  CAS, verifies the persisted state. "Completed" ONLY after verification.
   *  WC-BC16: after a successful apply, a select_model operation is propagated
   *  to the CONSUMED state (the modelSink) so the selection actually becomes the
   *  resolvable default the ordinary chat uses. A failing sink FAILS the apply
   *  (fail-closed: the selection is never silently dropped). */
  applyConfig(proposal: ConfigProposal, preview: GovernedPreview): ApplyOutcome {
    // WC-BC22: capture the PRE-apply governed state so a propagation failure
    // can be COMPENSATED (the versioned registry is rolled back to the
    // captured state). WizardConfigStore is the authoritative record of what
    // was applied; the consumed state (the modelSink / SettingsStore) is its
    // projection. The two writes are NOT atomic, so consistency is maintained
    // by (a) compensating the registry when propagation fails and (b) the
    // reconcileConsumedState() re-derivation below for a process interruption
    // BETWEEN the two writes.
    const prev = this.#opts.readConfigState ? this.#opts.readConfigState() : null;
    const result = confirmAndApply(this.#applyContext(), proposal, preview);
    if (!result.ok) return result;
    const selectOps = proposal.ops.filter((op) => op.kind === "select_model");
    const wdOps = proposal.ops.filter((op) => op.kind === "set_working_directory");
    if (selectOps.length === 0 && wdOps.length === 0) return result;
    const baseUrl = this.#session.state.modelEndpoint || undefined;
    // WC-BC16: when a consumed-state sink is wired (the gateway always wires it
    // from the real settings store), a select_model op is propagated and a
    // failing sink FAILS the apply (fail-closed — the selection is never
    // silently dropped). When NO sink is wired (an isolated surface with no
    // settings store) the apply stays backward-compatible: the op is recorded in
    // the wizard's versioned store but the consumed state is not touched.
    // WC-BC16: the select_model projection — when a consumed-state sink is
    // wired (the gateway always wires it from the real settings store) a
    // select_model op is propagated and a failing sink FAILS the apply
    // (fail-closed — the selection is never silently dropped). When NO sink
    // is wired (an isolated surface with no settings store) the apply stays
    // backward-compatible: the op is recorded in the wizard's versioned
    // store but the consumed state is not touched.
    if (selectOps.length > 0 && this.#opts.modelSink) {
      const baseUrl = this.#session.state.modelEndpoint || undefined;
      for (const op of selectOps) {
        const sink = this.#opts.modelSink({ modelId: op.target, baseUrl });
        if (!sink.ok) {
          // WC-BC22: COMPENSATE — roll the versioned registry back to the
          // captured pre-apply state so it NEVER claims an applied+versioned
          // change that was not propagated. The compensation is a CAS write at
          // the post-apply version (the registry's own persistence discipline);
          // if the compensation itself fails the apply stays failed and the
          // divergence is observable (never a silent success).
          if (prev && this.#opts.persistConfig) {
            const rollback = this.#opts.persistConfig(prev.appliedOps, result.state.version);
            if (!rollback.ok) {
              return {
                ok: false,
                code: sink.code ?? "model_sink_failed",
                reason: (sink.reason ?? "propagazione del modello fallita.") + " (rollback della registry non riuscito: " + rollback.reason + ")",
              };
            }
          }
          return { ok: false, code: sink.code ?? "model_sink_failed", reason: sink.reason ?? "propagazione del modello fallita." };
        }
      }
    }
    // WC16 (REV-G-001-89): the set_working_directory projection — SAME
    // fail-closed + compensation discipline: the LAST applied working-dir op
    // wins; a failing sink rolls the versioned registry back to the captured
    // state (the registry NEVER claims an applied+versioned change that was
    // not propagated). ABSENT sink => backward-compatible: the op stays
    // recorded in the governed store but the consumed scope is not touched.
    if (wdOps.length > 0 && this.#opts.workspaceSink) {
      const lastWd = wdOps[wdOps.length - 1];
      const wsink = this.#opts.workspaceSink({ dir: lastWd.target });
      if (!wsink.ok) {
        if (prev && this.#opts.persistConfig) {
          const rollback = this.#opts.persistConfig(prev.appliedOps, result.state.version);
          if (!rollback.ok) {
            return {
              ok: false,
              code: wsink.code ?? "workspace_sink_failed",
              reason: (wsink.reason ?? "propagazione della cartella di lavoro fallita.") + " (rollback della registry non riuscito: " + rollback.reason + ")",
            };
          }
        }
        return { ok: false, code: wsink.code ?? "workspace_sink_failed", reason: wsink.reason ?? "propagazione della cartella di lavoro fallita." };
      }
    }
    return result;
  }

  /** WC-BC22: reconcile the CONSUMED state (the modelSink / SettingsStore
   *  projection) with the AUTHORITATIVE governed record (WizardConfigStore.
   *  appliedOps). A process interruption BETWEEN the registry write and the
   *  projection write can leave the two divergent; this re-derives the
   *  projection from the authoritative record so the config the runtime
   *  actually consumes matches what was applied. Idempotent: when the two
   *  already agree the re-derivation is a no-op. ABSENT sink / absent applied
   *  select_model => nothing to reconcile (reported, not an error). */
  reconcileConsumedState(): { ok: boolean; reconciled: boolean; code?: string; reason?: string } {
    if (!this.#opts.modelSink && !this.#opts.workspaceSink) return { ok: true, reconciled: false };
    if (!this.#opts.readConfigState) return { ok: false, code: "state_unreadable", reason: "lettura dello stato governato non disponibile" };
    let state: { version: number; appliedOps: readonly { kind: string; target: string }[] };
    try {
      state = this.#opts.readConfigState();
    } catch (err) {
      return { ok: false, code: "state_unreadable", reason: String(err instanceof Error ? err.message : err) };
    }
    let reconciled = false;
    const selectOps = state.appliedOps.filter((op) => op.kind === "select_model");
    if (selectOps.length > 0 && this.#opts.modelSink) {
      const last = selectOps[selectOps.length - 1];
      const baseUrl = this.#session.state.modelEndpoint || undefined;
      const sink = this.#opts.modelSink({ modelId: last.target, baseUrl });
      if (!sink.ok) return { ok: false, code: sink.code ?? "model_sink_failed", reason: sink.reason ?? "propagazione del modello fallita." };
      reconciled = true;
    }
    // WC16: the working-dir projection is re-derived from the SAME
    // authoritative record (last set_working_directory op wins).
    const wdOps = state.appliedOps.filter((op) => op.kind === "set_working_directory");
    if (wdOps.length > 0 && this.#opts.workspaceSink) {
      const lastWd = wdOps[wdOps.length - 1];
      const wsink = this.#opts.workspaceSink({ dir: lastWd.target });
      if (!wsink.ok) return { ok: false, code: wsink.code ?? "workspace_sink_failed", reason: wsink.reason ?? "propagazione della cartella di lavoro fallita." };
      reconciled = true;
    }
    return { ok: true, reconciled };
  }

  // --- Governed restart + recovery (WC07) — seam-gated ----------------------

  /** Perform a governed restart for a configuration change. The launcher
   *  remains responsible for the process lifecycle; the actual restart is
   *  delegated to the injected seam (ABSENT => decision-only, fail-closed).
   *
   *  WC-BC08: the pre-restart conditions are derived by the BACKEND from the
   *  real host state (restartPreState observer), NEVER supplied by the client.
   *  An absent observer fails CLOSED: the restart refuses with code
   *  "precondition_unavailable" instead of trusting client-asserted values. */
  async restart(changeKind: ConfigChangeKind): Promise<RestartResult> {
    if (!this.#opts.restartPreState) {
      return {
        ok: false,
        strategy: classifyRestart(changeKind),
        code: "precondition_unavailable",
        reason: "precondizioni di riavvio non verificabili dal backend (fail-closed).",
      };
    }
    const preState = this.#opts.restartPreState();
    return this.#restarter.performRestart(changeKind, preState);
  }

  /** Whether the governed restarter is in recovery mode (observability). */
  get restartInRecovery(): boolean {
    return this.#restarter.isRecoveryMode();
  }
}
