// WC03 — Dedicated agent configuration session (ALPHA-WC03).
//
// A dedicated session that hosts the Wizard Chat configuration. It REUSES the
// WC02 deterministic bootstrap engine (wizard-bootstrap.ts) — it never
// re-implements it. Standalone and additive: it does not touch the Gateway
// baseline; the runtime wiring (isolated session store) is a later tranche.
//
// Four properties preserved (REV-G-001-84):
//  - ISOLATION: a dedicated scope (sessionId). The session holds only its own
//    setup state and proposal log. It never acquires from, mutates, or reads
//    governed memory (P19-C), ordinary conversation sessions, or Minions.
//  - CONTINUITY: Mode A (deterministic) <-> Mode B (agentic) transitions keep
//    the full WizardSetupState — no loss, no duplication.
//  - ADAPTIVENESS: the deterministic engine's completedSteps prevent redundant
//    questions (inherited from WC02); the session adds no new question loop.
//  - AUTHORITY: the model adapter interprets and proposes; the session RECORDS
//    proposals and NEVER applies them. Verification, authorization and
//    application belong to the backend (WC06). Model output is untrusted.
//
// Seam: `modelAdapter` is a FUNCTION option. ABSENT => Mode A only (the
// deterministic baseline, unchanged behaviour). PRESENT and modelAvailable =>
// Mode B enabled (additive, reversible, fail-closed).

import {
  type BootstrapEnvironment,
  type WizardInput,
  type WizardMode,
  type WizardSetupState,
  type WizardTurn,
  advanceWizard,
  createWizardSession,
  renderStep,
} from "./wizard-bootstrap.ts";

/** Session engine version (independent of the bootstrap state version). */
export const WIZARD_SESSION_VERSION = 1;

/** A model interpretation/proposal. Model output is UNTRUSTED: the session
 *  records it as a proposal and NEVER applies it (authority ceiling — the
 *  backend verifies, authorizes and applies; WC06). */
export interface ModelProposal {
  /** Proposed conversational reply (untrusted text; rendered as text only). */
  readonly reply?: string;
  /** Proposed configuration/state change (a PROPOSAL; never auto-applied). */
  readonly proposal?: Readonly<Record<string, unknown>>;
  /** Optional short rationale (untrusted text). */
  readonly rationale?: string;
}

/** Model adapter seam. ABSENT => Mode A only (deterministic baseline).
 *  PRESENT => Mode B eligible (when the model is also available). May be
 *  synchronous or asynchronous; the session awaits either. */
export type ModelAdapter = (
  prompt: string,
  ctx: { state: Readonly<WizardSetupState>; mode: WizardMode },
) => ModelProposal | Promise<ModelProposal>;

/** Construction options. Only `env` is required; everything else is optional
 *  and fail-closed (an absent adapter or availability means Mode A). */
export interface WizardSessionOptions {
  /** Injected environment facts (WC02 BootstrapEnvironment). */
  env: BootstrapEnvironment;
  /** Model adapter seam. ABSENT => deterministic Mode A baseline. */
  modelAdapter?: ModelAdapter;
  /** Current model availability (host signal). Default false => Mode A. */
  modelAvailable?: boolean;
  /** Dedicated scope id (isolation). Derived from env.now when omitted. */
  sessionId?: string;
  /** Injected clock (ms epoch). Defaults to a constant env.now. */
  now?: () => number;
  /** UI-W08 (REV-G-001-91): reads the AUTHORITATIVE applied configuration
   *  (the governed record: working directory, model selection, capability
   *  toggles). ABSENT => the session knows only its own setup state (the
   *  first-run welcome stays unchanged). Fail-closed: a throwing/unavailable
   *  reader is treated as "no applied configuration known". */
  appliedState?: () => { version: number; appliedOps: readonly { kind: string; target: string }[] } | null;
}

/** A dedicated configuration session (Mode A <-> Mode B).
 *
 *  The session is the isolation boundary: it owns its setup state and its
 *  proposal log and reaches nothing else. It is constructed from injected
 *  environment facts only (no host/network reads), so it is deterministic and
 *  testable. */
export class WizardAgentSession {
  /** Dedicated scope id — the isolation boundary (never shared, never reused
   *  by ordinary conversation sessions or Minions). */
  readonly sessionId: string;

  private readonly env: BootstrapEnvironment;
  private readonly adapter: ModelAdapter | undefined;
  private readonly clock: () => number;
  private _state: WizardSetupState;
  private _modelAvailable: boolean;
  private _proposals: ModelProposal[] = [];
  private _transitions = 0;
  private readonly appliedState:
    | (() => { version: number; appliedOps: readonly { kind: string; target: string }[] } | null)
    | undefined;

  constructor(opts: WizardSessionOptions) {
    this.env = opts.env;
    this.adapter = opts.modelAdapter;
    this.clock = opts.now ?? (() => opts.env.now);
    this.sessionId = opts.sessionId ?? `wizcfg-${opts.env.now}`;
    this._modelAvailable = opts.modelAvailable ?? false;
    this.appliedState = opts.appliedState;
    // The bootstrap engine always starts in Mode A; the session re-anchors the
    // mode field to the derived mode (B only when a model is available AND an
    // adapter is present).
    // UI-BC06 (REV-G-001-94 §7): re-entry over an installation that already
    // carries governed state. The folder clause comes from the REAL applied
    // governed ops (appliedState); the model clause from the host-derived
    // persistent-settings flag. A fresh installation gets no reopening flags.
    const applied = this.appliedState ? this.appliedState() : null;
    const folderAuthorized = Boolean(
      applied?.appliedOps?.some((o) => o.kind === "set_working_directory" && o.target),
    );
    const reopening = { model: opts.env.modelAlreadyConfigured === true, folder: folderAuthorized };
    this._state = this._withMode(createWizardSession({ ...opts.env, reopening }));
  }

  /** Derived mode: B only when the model is available AND an adapter exists.
   *  Fail-closed: an absent adapter or availability means A. */
  private _derivedMode(): WizardMode {
    return this._modelAvailable && this.adapter ? "B" : "A";
  }

  /** Keep the state's mode field in sync with the derived mode. */
  private _withMode(state: WizardSetupState): WizardSetupState {
    const m = this._derivedMode();
    return state.mode === m ? state : { ...state, mode: m };
  }

  /** Current mode (A = deterministic bootstrap, B = agentic configuration). */
  get mode(): WizardMode {
    return this._state.mode;
  }

  /** Read-only view of the setup state — the continuity anchor preserved
   *  across every Mode A<->B transition. */
  get state(): Readonly<WizardSetupState> {
    return this._state;
  }

  /** Current model availability (host signal). */
  get modelAvailable(): boolean {
    return this._modelAvailable;
  }

  /** Recorded model proposals. NEVER applied by the session (authority
   *  ceiling). Returned as a fresh array (no external mutation). */
  get proposals(): readonly ModelProposal[] {
    return this._proposals.slice();
  }

  /** Number of Mode A<->B transitions observed (observability). */
  get transitions(): number {
    return this._transitions;
  }

  /** WC-BC14: the most recent MODEL-DERIVED configuration plan (the structured
   *  `proposal` of the latest recorded ModelProposal that carries one). This is
   *  the model's reasoning output — the browser must NOT rebuild an authoritative
   *  admin plan. Returns undefined when no model proposal exists (Mode A or no
   *  proposal yet), so the caller falls back to the deterministic plan. */
  get modelPlan(): Readonly<Record<string, unknown>> | undefined {
    for (let i = this._proposals.length - 1; i >= 0; i--) {
      const pr = this._proposals[i];
      if (pr && typeof pr.proposal === "object" && pr.proposal !== null) {
        return pr.proposal;
      }
    }
    return undefined;
  }

  /** UI-W08: the applied-ops fold as seen by this session (fail-closed: an
   *  absent or throwing reader => no applied configuration known). */
  private _applied(): { version: number; appliedOps: readonly { kind: string; target: string }[] } | null {
    if (!this.appliedState) return null;
    try {
      return this.appliedState() ?? null;
    } catch {
      return null;
    }
  }

  /** UI-W08: does a real configuration already exist for this operator?
   *  Condition (per the reviewer): the NAME is set AND at least one of
   *  model / working-directory / capabilities was really applied (session
   *  state OR the authoritative governed record). Mode A deterministic
   *  behaviour is untouched when no model and nothing applied exists. */
  private _hasExistingConfiguration(): boolean {
    const st = this._state;
    if (st.name === "") return false;
    const applied = this._applied();
    const ops = applied && Array.isArray(applied.appliedOps) ? applied.appliedOps : [];
    return (
      st.model !== "" ||
      st.modelEndpoint !== "" ||
      st.configDecision !== "" ||
      ops.length > 0
    );
  }

  /** UI-W08: a contextual opening replaces the first-run welcome when the
   *  wizard is RE-OPENED with an existing configuration. The state items are
   *  REAL (session state + the authoritative applied record); nothing is
   *  invented. Only the first-run welcome and the end-of-flow view are
   *  replaced — mid-conversation steps keep their deterministic questions. */
  private _contextualOpening(): WizardTurn | null {
    const st = this._state;
    if (st.step !== "welcome" && !(st.step === "recommended-setup" && st.complete)) return null;
    if (!this._hasExistingConfiguration()) return null;
    const items: string[] = [];
    if (st.modelVerified && st.model !== "") items.push("il modello è collegato e verificato");
    else if (st.model !== "") items.push("il modello è selezionato");
    const applied = this._applied();
    const ops = applied && Array.isArray(applied.appliedOps) ? applied.appliedOps : [];
    const hasOp = (kind: string, target?: string): boolean =>
      ops.some((o) => o.kind === kind && (target === undefined || o.target === target));
    if (hasOp("set_working_directory")) items.push("la cartella di lavoro è autorizzata");
    if (hasOp("select_model") && st.model === "") items.push("il modello è collegato");
    if (hasOp("enable_capability", "memory.governed")) items.push("la memoria personale è attiva");
    if (hasOp("disable_capability", "memory.governed")) items.push("la memoria personale è disattivata");
    const status = items.length > 0 ? items.join(", ") : "la tua configurazione è salvata";
    const greeting = st.name !== "" ? "Ciao " + st.name + "!" : "Ciao!";
    const t = renderStep(st, this.env);
    t.messages = [greeting + " " + status.charAt(0).toUpperCase() + status.slice(1) + ". Cosa vuoi modificare?"];
    t.expect = "free-text";
    t.reopening = true;
    if (applied) t.appliedConfiguration = { version: applied.version, ops: ops.map((o) => ({ kind: o.kind, target: o.target })) };
    if (this.env.workingDir) t.workingDir = this.env.workingDir;
    return t;
  }

  /** (Re)present the current step without consuming input. UI-W08: a reopened
   *  wizard with an existing configuration presents a contextual opening
   *  instead of the first-run welcome; otherwise the deterministic step is
   *  presented unchanged. */
  render(): WizardTurn {
    const opening = this._contextualOpening();
    if (opening) return opening;
    const turn = renderStep(this._state, this.env);
    // UI-W04: fold the authoritative applied configuration into the turn so
    // the side summary can show REAL applied values (fail-closed: absent =>
    // the field is simply not set).
    const applied = this._applied();
    if (applied && Array.isArray(applied.appliedOps) && applied.appliedOps.length > 0) {
      turn.appliedConfiguration = {
        version: applied.version,
        ops: applied.appliedOps.map((o) => ({ kind: o.kind, target: o.target })),
      };
    }
    // UI-W06: the REAL working-directory fact (injected environment), so the
    // frontend can represent the filesystem perimeter without inventing a path.
    if (this.env.workingDir) turn.workingDir = this.env.workingDir;
    return turn;
  }

  /** Feed one user input into the session.
   *  - Mode A: deterministic advance through the WC02 engine.
   *  - Mode B: additionally consult the model adapter; its output is RECORDED
   *    as a proposal and NEVER applied. The deterministic engine remains the
   *    state backbone (continuity + fail-closed validation).
   *  The session never applies configuration, never elevates authority and
   *  never fakes progress past a reserved seam. */
  async handleTurn(input: WizardInput | null): Promise<WizardTurn> {
    // UI-W08: during a contextual RE-OPENING the user is invited to describe
    // what to change ("Cosa vuoi modificare?"). A free-text request is routed
    // into the DETERMINISTIC modify loop (configDecision "modify" + note), so
    // the proposal is rebuilt and re-previewed — propose/preview/apply remains
    // the only mutation path. The routing is additive: it fires only when an
    // existing configuration is present AND the input is free text.
    if (input && input.kind === "free-text") {
      const st = this._state;
      const reopeningContext =
        (st.step === "welcome" || (st.step === "recommended-setup" && st.complete)) &&
        this._hasExistingConfiguration();
      if (reopeningContext && st.configDecision !== "modify") {
        const r = advanceWizard(this._state, { kind: "quick-reply", label: "Voglio modificarla" }, this.env);
        this._state = this._withMode(r.state);
      }
    }
    let modelReply: string | undefined;
    if (this.mode === "B" && this.adapter) {
      const proposal = await this.adapter(buildPrompt(this._state, input), {
        state: this._state,
        mode: this.mode,
      });
      this._proposals.push(proposal);
      // WC-BC09: the model's conversational reply DRIVES the conversation in
      // Mode B. It is UNTRUSTED content: surfaced for rendering as text only,
      // NEVER applied. The deterministic engine below remains the state
      // backbone (continuity + fail-closed validation) but no longer replaces
      // the model's voice.
      modelReply = typeof proposal.reply === "string" && proposal.reply.trim() !== ""
        ? proposal.reply.trim()
        : undefined;
    }
    const result = advanceWizard(this._state, input, this.env);
    this._state = this._withMode(result.state);
    // WC-BC09: in Mode B the model's reply leads; the deterministic turn still
    // carries the step/progress/input-expectation backbone.
    return modelReply ? { ...result.turn, modelReply } : result.turn;
  }

  /** Model availability changed => transition A<->B. The full setup state is
   *  preserved (continuity: no loss, no duplication). Returns the new mode.
   *  This is the deterministic-continuation path when a model drops mid
   *  configuration, and the resumption path when it returns. */
  setModelAvailable(available: boolean): WizardMode {
    this._modelAvailable = available;
    const next = this._derivedMode();
    if (next !== this._state.mode) this._transitions += 1;
    this._state = this._withMode({ ...this._state, updatedAt: this.clock() });
    return this._state.mode;
  }
}

/** Build the prompt for the model adapter from the current state + input.
 *  Deterministic and secret-free: it carries only the first name, goals,
 *  profile and model-choice label (never an endpoint, credential or token).
 *  The adapter also receives the full state via its `ctx` argument; the
 *  prompt string itself stays minimal. */
function buildPrompt(state: WizardSetupState, input: WizardInput | null): string {
  const parts: string[] = [
    `Configurazione OI — passo attuale: ${state.step}.`,
    `Nome dichiarato: ${state.name || "(non ancora dichiarato)"}.`,
    `Obiettivi: ${state.goals.length > 0 ? state.goals.join(", ") : "(nessuno)"}.`,
    `Profilo: ${state.profile || "(non ancora scelto)"}.`,
    `Scelta modello: ${state.modelChoice || "(non ancora fatta)"}.`,
  ];
  if (input) {
    if (input.kind === "free-text") {
      parts.push(`L'utente scrive: "${input.text ?? ""}".`);
    } else if (input.kind === "quick-reply") {
      parts.push(`L'utente sceglie: "${input.label ?? ""}".`);
    } else {
      parts.push(`L'utente seleziona: "${(input.labels ?? []).join(", ")}".`);
    }
  }
  return parts.join(" ");
}
