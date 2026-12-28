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
import { SettingsStore, chatOnce, fetchProviderModels } from "./models.ts";
import type { DiscoveryInput, ProviderProbe, ProviderProbeInput, ProviderProbeResult } from "./provider-capability.ts";
import { canonicalHash } from "./p17-admin-store.ts";
import type { ModelAdapter, ModelProposal } from "./wizard-session.ts";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { WizardService } from "./wizard-service.ts";
import {
  dispatchConfigTool,
  ConfigProposalStore,
  type ConfigOp,
  type ConfigToolContext,
  type AuthorityCeilingInput,
} from "./config-tools.ts";
import type { ConfigState, PersistFn } from "./config-apply.ts";
import { restoreLockPath } from "./instances.ts";
import type { RestartFn, RestartStrategy, ConfigChangeKind } from "./governed-restart.ts";
import { spawn } from "node:child_process";
import { buildCapabilityRegistry, compactIndexForModel, type CapabilityRegistry } from "./capability-registry.ts";

/** The operation kinds the configuration session may propose. Forbidden kinds
 *  (shell, read_credentials, elevate_owner, …) are refused unconditionally by
 *  the WC05 ceiling regardless of this set. */
const WIZARD_OP_KINDS: readonly string[] = [
  "enable_capability",
  "disable_capability",
  "select_model",
  "set_working_directory",
];

// ============================================================================
// WC-BC10 — AGENTIC CONFIGURATION TOOLS (dedicated profile over the EXISTING
// agent primitive). The model is the configurator; the backend is authority.
// This reuses the SAME chatOnce tool-call loop pattern as the gateway's
// AgentRuntime (agents.ts) with a DEDICATED system prompt + a RESTRICTED
// catalog of the 7 governed configuration tools (config-tools.ts). It is NOT a
// second agent loop: every tool dispatches through dispatchConfigTool, which
// enforces the authority ceiling and never applies anything itself.
// ============================================================================

/** The dedicated configuration system prompt (Italian, jargon-free). It tells
 *  the model its role (configurator), the authority boundary (backend verifies
 *  + applies), and that it must use the provided tools to inspect real state
 *  before proposing. UNTRUSTED output: rendered as text only. */
const WIZARD_SYSTEM_PROMPT = [
  "Sei il configuratore conversazionale di OI (Open Intelligence).",
  "Il tuo ruolo: capire cosa vuole l'utente, fare le domande giuste al momento",
  "giusto, spiegare le funzionalità disponibili e proporre la configurazione.",
  "",
  "AUTORITÀ: conosci lo stato reale del sistema SOLO tramite gli strumenti che",
  "ti vengono forniti. Il backend verifica le autorizzazioni, valida ed esegue",
  "le modifiche; tu NON applichi mai nulla direttamente. Ogni proposta passa",
  "dal tetto di autorità e richiede il consenso esplicito dell'utente.",
  "",
  "REGOLE:",
  "- Prima di proporre una modifica, usa get_setup_status o describe_capability",
  "  per verificare lo stato reale. Non inventare funzionalità né disponibilità.",
  "- Rispondi in italiano, in modo chiaro e senza gergo tecnico.",
  "- Quando proponi una configurazione, usa propose_configuration con le",
  "  operazioni valide (enable_capability, disable_capability, select_model,",
  "  set_working_directory). Poi preview_configuration per mostrare l'effetto.",
  "- Non chiedere mai credenziali, non elevare privilegi, non disattivare l'",
  "  audit, non installare software senza consenso esplicito.",
  "- Se una richiesta è fuori dal tuo ruolo, spiegalo con chiarezza.",
].join("\n");

/** The restricted tool catalog offered to the model (OpenAI function-calling
 *  shape). Each entry maps to a governed config tool dispatched through
 *  dispatchConfigTool — the backend enforces the ceiling on every call. */
const WIZARD_TOOL_DEFS: readonly { name: string; description: string; parameters: Record<string, unknown> }[] = [
  {
    name: "describe_capability",
    description: "Descrive una capacità specifica del sistema (id, nome, descrizione, stato, come si configura). Usa questo prima di proporla.",
    parameters: { type: "object", properties: { id: { type: "string", description: "id della capacità (vedi indice capacità)" } }, required: ["id"] },
  },
  {
    name: "check_availability",
    description: "Verifica se una capacità è disponibile/operativa ora e perché (stato reale, mai inventato).",
    parameters: { type: "object", properties: { id: { type: "string", description: "id della capacità" } }, required: ["id"] },
  },
  {
    name: "get_setup_status",
    description: "Restituisce lo stato complessivo della configurazione: quali capacità sono operative, configurate o mancanti E la configurazione GOVERNATA applicata (appliedConfiguration: cartella di lavoro autorizzata, modello selezionato, capacità attivate/disattivate). Usalo per orientarti e per rispondere a domande tipo \"quali autorizzazioni mi hai concesso?\".",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "propose_configuration",
    description: "Propone una o più operazioni di configurazione. Il backend verifica il tetto di autorità; le operazioni negate restano negate. NON applica nulla.",
    parameters: {
      type: "object",
      properties: {
        ops: {
          type: "array",
          description: "Operazioni da proporre.",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["enable_capability", "disable_capability", "select_model", "set_working_directory"] },
              target: { type: "string", description: "id capacità / id modello / percorso directory" },
              requiresConsent: { type: "boolean", description: "vero se serve consenso esplicito dell'utente" },
            },
            required: ["kind", "target"],
          },
        },
      },
      required: ["ops"],
    },
  },
  {
    name: "preview_configuration",
    description: "Mostra in anteprima (senza effetti collaterali) l'impatto di una proposta esistente: denieghi previsti e modifiche. Usa l'id restituito da propose_configuration.",
    parameters: { type: "object", properties: { id: { type: "string", description: "id della proposta" } }, required: ["id"] },
  },
  {
    name: "discard_proposal",
    description: "Scarta una proposta (non tocca la configurazione esistente, che non è mai stata applicata).",
    parameters: { type: "object", properties: { id: { type: "string", description: "id della proposta" } }, required: ["id"] },
  },
  {
    name: "verify_configuration",
    description: "Verifica finale: legge lo stato autorevole e riporta cosa è operativo. Non applica nulla.",
    parameters: { type: "object", properties: {} },
  },
];

/** Build the compact capability index injected into the system context so the
 *  model knows what actually exists (real state, never fabricated). */
function buildCapabilityIndex(registry: CapabilityRegistry): string {
  const idx = compactIndexForModel(registry);
  if (!idx.length) return "(nessuna capacità registrata)";
  return idx.map((c) => `${c.id} — ${c.name}: ${c.oneLiner} [${c.state}]`).join("\n");
}


/** A versioned, file-backed configuration store for the governed apply.
 *  Mirrors the gateway's own persistence discipline (atomicWrite + 0o600 under
 *  a 0o700 directory). The apply ALWAYS re-reads this state (WC06) — the store
 *  never trusts a preview's snapshot. */
export class WizardConfigStore {
  #file: string;
  #state: ConfigState;
  /** Per-version operation records (append-only). The EFFECTIVE authoritative
   *  state (ConfigState.appliedOps = "the operations currently in effect",
   *  config-apply.ts contract) is the FOLD of every record: last op per
   *  (kind,target) wins. This makes cumulative grants revocable-by-later-op
   *  and recallable in full, while a rollback persist(prev.effective) still
   *  overrides correctly (last-wins). Backward compatible: a legacy document
   *  without `history` folds as a single record. */
  #history: ConfigOp[][];
  // WC-BC07: a corrupt/unreadable document is a HARD failure. It must NOT be
  // silently reset to the initial state (that would allow a fresh bootstrap or
  // an implicit overwrite of the owner's configuration). When corrupted, every
  // read reports the corruption and every write refuses.
  #corrupt: boolean;

  constructor(dataDir: string) {
    this.#file = join(dataDir, "wizard", "config.json");
    const loaded = this.#load();
    this.#state = loaded.state;
    this.#history = loaded.history;
    this.#corrupt = loaded.corrupt;
  }

  /** Fold every per-version record into the effective op list (last per
   *  (kind,target) wins, first-seen order preserved). */
  static #fold(records: ConfigOp[][]): ConfigOp[] {
    const order: string[] = [];
    const byKey = new Map<string, ConfigOp>();
    for (const rec of records) {
      for (const op of rec) {
        const key = op.kind + ":" + op.target;
        if (!byKey.has(key)) order.push(key);
        byKey.set(key, { ...op });
      }
    }
    return order.map((k) => byKey.get(k)!);
  }

  /** Load the store. Returns {state, corrupt}: corrupt=true means the file
   *  exists but cannot be trusted (unreadable, unparseable, or structurally
   *  invalid). A MISSING file is NOT corrupt — it is a clean initial state. */
  #load(): { state: ConfigState; history: ConfigOp[][]; corrupt: boolean } {
    const initial: ConfigState = { version: 0, appliedOps: [] };
    if (!existsSync(this.#file)) return { state: initial, history: [], corrupt: false };
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.#file, "utf8")) as unknown;
    } catch {
      return { state: initial, history: [], corrupt: true };
    }
    if (
      !raw ||
      typeof raw !== "object" ||
      typeof (raw as ConfigState).version !== "number" ||
      !Array.isArray((raw as ConfigState).appliedOps)
    ) {
      return { state: initial, history: [], corrupt: true };
    }
    const appliedOps = (raw as ConfigState).appliedOps as ConfigOp[];
    const rawHistory = (raw as { history?: unknown }).history;
    const history: ConfigOp[][] =
      Array.isArray(rawHistory) && rawHistory.every((r) => Array.isArray(r))
        ? (rawHistory as ConfigOp[][]).map((r) => r.map((o) => ({ ...o })))
        : [appliedOps.map((o) => ({ ...o }))];
    return { state: { version: (raw as ConfigState).version, appliedOps }, history, corrupt: false };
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
      appliedOps: WizardConfigStore.#fold(this.#history).map((o) => ({ ...o })),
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
    const record = ops.map((o) => ({ ...o }));
    const history = [...this.#history, record];
    const next: ConfigState = {
      version: expectedVersion + 1,
      appliedOps: WizardConfigStore.#fold(history),
    };
    const doc = { version: next.version, appliedOps: next.appliedOps, history };
    try {
      mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
      atomicWrite(this.#file, JSON.stringify(doc, null, 2), 0o600);
    } catch (err) {
      return { ok: false, code: "persist_failed", reason: String(err instanceof Error ? err.message : err) };
    }
    this.#state = next;
    this.#history = history;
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
  /** UI-BC05: the REAL local-device capability list (folder-preview faculties). */
  localCapabilities?: () => string[];
  /** WC-BC13: the REAL capability runtime input derived from the gateway's
   *  actual config (deriveConfiguredFromGatewayConfig). ABSENT => an empty
   *  (safe) registry — the wizard reports nothing operational (fail-closed). */
  capabilityInput?: import("./capability-registry.ts").CapabilityRuntimeInput;
  /** WC-BC10/BC15: the authority ceiling the governed tools enforce. When
   *  ABSENT the ceiling is empty (deny-all) — tools refuse rather than act. */
  authorityCeiling?: AuthorityCeilingInput;
  /** WC-BC15: the P17 administration composition input. When PRESENT and
   *  enabled, an operator is admin-authorized ONLY when their identity is in
   *  hostAuthorizedIdentities (EMPTY => NO administration, fail closed —
   *  AUTH-F02). When ABSENT/disabled the local bootstrap owner (admin ctx) is
   *  authorized. Identifiable context alone is NEVER admin authorization. */
  p17Administration?: {
    enabled: boolean;
    hostAuthorizedIdentities?: readonly string[];
  };
  /** WC-BC21: LIVE operator authorization against the CURRENT administration
   *  service. When PRESENT (and P17 is enabled) this is the SOLE authorization
   *  authority for an operator — re-evaluated at EVERY write and at the
   *  discipline-gated reads, honouring runtime AND durable revocations, so a
   *  revocation is honoured on an OPEN connection (NO restart as a necessary
   *  condition). The host wires this to the CURRENT P17 administration service
   *  (authorizeOperator over the re-resolved effective set). ABSENT => the
   *  wizard falls back to the static hostAuthorizedIdentities snapshot (legacy
   *  composition). Returns {authorized, code?, reason?}. */
  p17AuthorityCheck?: (ctx: { admin?: boolean; deviceId?: string; sessionKey?: string }) => { authorized: boolean; code?: string; reason?: string };
  /** WC-BC15: whether an OWNERLESS (anonymous) bootstrap conversation is
   *  currently permitted. ABSENT/false => fail CLOSED: an anonymous caller is
   *  REFUSED the bootstrap read-side (ownerless bootstrap is ONLY available
   *  during a verified LOCAL bootstrap, which the host signals). The gateway
   *  sets this from its verified-local-bootstrap condition. */
  ownerlessBootstrap?: boolean;
  /** WC-BC17: the restart seam the GovernedRestarter delegates an actual
   *  restart to. ABSENT => the default strategy-aware production seam (live
   *  changes report ok; a genuine process restart is a guarded re-exec). PRESENT
   *  => the injected seam is used (tests/witnesses inject a deterministic one). */
  restartSeam?: RestartFn;
  /** WC-BC17: host observation hooks for the restart preconditions the wizard
   *  cannot derive on its own. ABSENT => the observer falls back to the real
   *  persisted-state integrity it CAN verify (fail-safe toward the observable
   *  truth, never a fabricated "all clear"). */
  observeJournalConsistent?: () => boolean;
  observeInFlightEffectsIncompatible?: () => boolean;
  /** WC-BC23: the process-lifecycle owner (the launcher). The production
   *  restart seam delegates the governed stop (resource release: port,
   *  restore.lock, journal) to this owner BEFORE spawning a successor — it
   *  NEVER does a bare spawn+exit that could leave those resources occupied
   *  for the successor (which would then refuse to start on the held lock).
   *  ABSENT => a genuine process restart is REFUSED (fail-closed); live
   *  strategies (immediate / provider_reload / live_reeval) are unaffected. */
  lifecycle?: RestartLifecycle;
}

/** WC-BC23: the process-lifecycle owner. A governed restart performs a
 *  governed stop (resource release) BEFORE the successor is spawned, so the
 *  successor starts from a clean state instead of finding the port /
 *  dataDir / ownership still occupied. */
export interface RestartLifecycle {
  /** Governed stop + resource release. Resolves when the gateway is
   *  quiescent and its port / restore.lock / journal are released. A
   *  failed stop means the restart is REFUSED (the successor is never
   *  spawned over occupied resources). */
  governedStop(): Promise<{ ok: boolean; code?: string; reason?: string }>;
}

/** WC-BC10: the dependencies the agentic adapter needs to run its bounded
 *  tool-call loop over the EXISTING agent primitive. The registry + ceiling +
 *  proposal store are the SAME objects the governed flow uses, so a tool call
 *  the model makes is verified by the backend authority, never self-granted. */
export interface AgenticAdapterDeps {
  settings: SettingsStore;
  /** Builds the ConfigToolContext for dispatchConfigTool (registry + ceiling
   *  + proposal store). Called per turn so the registry reflects real state. */
  toolContext: () => ConfigToolContext;
  /** WC-BC11: called on a SUCCESSFUL inference (positive confirmation => the
   *  model is verified reachable). ABSENT => no reachability signal. */
  onReachable?: () => void;
  /** WC-BC11: called on an INFERENCE ERROR (the provider is unreachable or
   *  the dispatch failed => B->A). ABSENT => no reachability signal. */
  onUnreachable?: () => void;
}

/** Build the REAL AGENTIC model adapter (WC-BC10): it reuses the gateway's
 *  existing chatOnce tool-call loop (the same primitive as AgentRuntime) with
 *  a DEDICATED system prompt + capability index + the restricted 7-tool
 *  governed catalog. It is NOT a second agent loop: every tool dispatches
 *  through dispatchConfigTool (backend authority). Fail-closed: no default
 *  model => empty proposal (Mode A); any dispatch error => empty proposal
 *  (deterministic continuation). The model's reply DRIVES the conversation
 *  (WC-BC09); proposals are recorded, NEVER applied by the session. */
/** REV-G-001-92 §1: per-turn AUTHORITATIVE state block injected into the
 *  agentic system prompt. The runtime GUARANTEES acquisition of the current
 *  governed record on EVERY turn (fresh read of the authoritative record,
 *  never the model's memory); when the source is unreadable the block
 *  DECLARES the inability to verify instead of letting the model answer from
 *  assumptions or stale information. Structural, not wording-based: the same
 *  governed record that `get_setup_status` reports is re-read per turn. */
function authoritativeStateBlock(settings: SettingsStore, toolCtx: ConfigToolContext, turnTools?: readonly string[]): string {
  const head = "\n\nSTATO AUTOREVOLE CORRENTE (riletto a questo turno dalle fonti applicative; non supporre nulla oltre questo blocco. Se una voce risulta «non verificabile», dichiaralo esplicitamente invece di rispondere supponendo):\n";
  void settings;
  let st: { version: number; appliedOps: Array<{ kind: string; target: string }> } | null = null;
  try { st = toolCtx.applied ? toolCtx.applied() : null; } catch { st = null; }
  if (!st || !Array.isArray(st.appliedOps)) {
    return head + "- Stato configurazione: NON VERIFICABILE (fonte illeggibile o assente). Dichiara esplicitamente che non è verificabile, non rispondere supponendo.\n";
  }
  const wd = [...st.appliedOps].reverse().find((o) => o.kind === "set_working_directory");
  const sm = [...st.appliedOps].reverse().find((o) => o.kind === "select_model");
  const caps = st.appliedOps.filter((o) => o.kind === "enable_capability" || o.kind === "disable_capability");
  const lines: string[] = [`- Versione configurazione applicata: ${st.version}`];
  lines.push(`- Cartella di lavoro autorizzata: ${wd ? wd.target : "nessuna"}`);
  if (caps.length) {
    const lastByTarget = new Map<string, string>();
    for (const c of caps) lastByTarget.set(c.target, c.kind === "enable_capability" ? "attiva" : "disattivata");
    lines.push(`- Funzionalità: ${[...lastByTarget.entries()].map(([t, s]) => `${t}: ${s}`).join(", ")}`);
  } else {
    lines.push("- Funzionalità: nessuna abilitata o disabilitata tramite il configuratore");
  }
  // UI-BC07 (REV-G-001-97 §5): the model identity is reconciled across BOTH
  // real sources (wizard op first, then the CONSUMED settings default) so the
  // model can never be denied by one source while another states it.
  let consumedDefault: { providerId?: string; modelId?: string } | undefined;
  try { consumedDefault = settings.get().default; } catch { consumedDefault = undefined; }
  const modelId = sm ? sm.target : consumedDefault && consumedDefault.modelId ? consumedDefault.modelId : "";
  lines.push(`- Modello selezionato: ${modelId ? modelId + (sm ? "" : " (dal record consumato)") : "nessuno"}`);
  // BC04 (REV-G-001-97 §4, REV-G-001-98 §4): the representation handed to the
  // model DERIVES FROM THE REAL CONDITIONS OF THIS TURN:
  //  - the CALLABLE tool set is the turn's own tool definitions (NOT the
  //    capability index: catalog and callable set are distinct concepts);
  //  - catalog capabilities that are NOT callable this turn are named as such;
  //  - the Obsidian state comes from the ACTUAL configuration (env vault +
  //    real existence + registry state), never a fixed declaration;
  //  - the perimeter line reflects the applied record.
  try {
    const callable = turnTools && turnTools.length ? turnTools.slice(0, 24) : [];
    if (callable.length) lines.push(`- Strumenti effettivamente invocabili in questo turno: ${callable.join(", ")}`);
    let catalog: string[] = [];
    try { catalog = compactIndexForModel(toolCtx.registry, { includeUnavailable: true }).map((c) => c.id).filter(Boolean); } catch { catalog = []; }
    const notCallable = catalog.filter((id) => !callable.includes(id));
    if (notCallable.length) lines.push(`- Capacità nel catalogo ma NON invocabili in questo turno: ${notCallable.slice(0, 24).join(", ")}.`);
    // Obsidian representation (REV-G-001-99 §2, REV-G-001-100 §1 P1): FOUR
    // DISTINCT conditions derived from the CANONICAL capability id and the
    // REAL registry states (operational/configured/installed/suspended/
    // unavailable) — never a synthetic identifier, never "absence = authorized":
    //  - configurata: il record/operator ha composto la capacità (stato
    //    configurato o operativo);
    //  - risorsa disponibile: esistenza reale della directory vault;
    //  - autorizzata per l'operatore corrente: decisione INDIPENDENTE
    //    dell'autorità corrente — stato "operational" (configurata + dipendenze
    //    + permessi + check, non sospesa);
    //  - Operazione effettivamente consentita nel turno: tool obsidian
    //    presente nel set invocabile di questo turno.
    const OBS_CANONICAL_ID = "integration.obsidian";
    const vault = typeof process !== "undefined" ? process.env.OH_OBSIDIAN_VAULT ?? "" : "";
    let stateById = new Map<string, string>();
    try { for (const c of compactIndexForModel(toolCtx.registry, { includeUnavailable: true })) stateById.set(c.id, c.state); } catch { /* omit */ }
    const obsState = stateById.get(OBS_CANONICAL_ID) ?? "unavailable";
    const configured = obsState === "configured" || obsState === "operational";
    const resourcePath = vault !== "" ? vault : "/root/Obsidian";
    let resourceAvailable = false;
    try { resourceAvailable = existsSync(resourcePath); } catch { resourceAvailable = false; }
    // Authorization is an ACTUAL authority decision for operator + operation
    // (REV-G-001-101 §2): the operator's ceiling must permit the enabling op
    // kind AND the governed record must carry the applied enablement. The
    // registry "operational" state alone does NOT prove operator
    // authorization. When the authority information is unavailable at context
    // build time, the uncertainty is DECLARED ("da verificare al momento
    // dell'utilizzo") instead of being guessed.
    const ceiling = toolCtx.ceiling as { operatorAuthorityKinds?: ReadonlySet<string> } | undefined;
    const kinds = ceiling?.operatorAuthorityKinds;
    const kindsKnown = kinds instanceof Set || Array.isArray(kinds) || (kinds && typeof (kinds as { has?: unknown }).has === "function");
    let appliedEnablement = false;
    try {
      const rec = toolCtx.applied?.();
      appliedEnablement = Boolean(rec?.appliedOps?.some((op) => op.kind === "enable_capability" && op.target === OBS_CANONICAL_ID));
    } catch { appliedEnablement = false; }
    let authorizedLine: string;
    if (!kindsKnown) authorizedLine = "da verificare al momento dell'utilizzo (decisione dell'autorità non disponibile alla costruzione del contesto)";
    else if (!(kinds as ReadonlySet<string>).has("enable_capability")) authorizedLine = "no (l'autorità dell'operatore corrente non(abilita)(enable_capability))";
    else if (!appliedEnablement) authorizedLine = "no (abilitazione non applicata nel record governato)";
    else authorizedLine = "sì (decisione effettiva dell'autorità: abilitazione applicata nel record)";
    const permitted = callable.some((n) => n.startsWith("obsidian"));
    lines.push(`- Integrazione Obsidian (capacità canonica ${OBS_CANONICAL_ID}, stato registro: ${obsState}): configurata: ${configured ? "sì" : "no"}; risorsa disponibile: ${resourceAvailable ? "sì" : "no"}; autorizzata per l'operatore corrente: ${authorizedLine}; Operazione effettivamente consentita in questo turno: ${permitted ? "sì" : "no"}.`);
    if (wd) lines.push(`- Limitazioni operative: perimetro di lavoro attivo ⇒ esecuzioni esterne non consentite; le scritture restano confinate a ${wd.target}.`);
    if (wd) lines.push(`- Destinazione predefinita per note e file creati dall'utente: ${wd.target}.`);
  } catch { /* the block never fabricates: an unreadable source simply omits the line */ }
  return head + lines.join("\n") + "\n";
}

/** TEST-ONLY alias (REV-G-001-98 §4): the turn-true representation is
 *  witnessable without booting a gateway. Production path unchanged. */
export const authoritativeStateBlockForTest = authoritativeStateBlock;

function buildAgenticAdapter(deps: AgenticAdapterDeps): ModelAdapter {
  const MAX_TURNS = 6; // bounded loop — never an unbounded agent run
  return async (prompt, ctx): Promise<ModelProposal> => {
    const resolved = deps.settings.resolveDefault();
    if (!resolved) return {}; // clean install: no model yet -> Mode A
    const toolCtx = deps.toolContext();
    const capIndex = buildCapabilityIndex(toolCtx.registry);
    const system = WIZARD_SYSTEM_PROMPT + "\n\nINDICE CAPACITÀ (stato reale):\n" + capIndex + authoritativeStateBlock(deps.settings, toolCtx, WIZARD_TOOL_DEFS.map((t) => t.name));
    const messages: unknown[] = [
      { role: "system", content: system },
      { role: "user", content: prompt },
    ];
    const toolDefs = WIZARD_TOOL_DEFS.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    try {
      for (let turn = 0; turn < MAX_TURNS; turn++) {
        const out = await chatOnce({
          baseUrl: resolved.baseUrl,
          apiKey: resolved.apiKey,
          model: resolved.model.id,
          effort: resolved.effort,
          messages,
          tools: toolDefs,
        });
        const msg = (out as { choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown[] } }> })
          ?.choices?.[0]?.message ?? {};
        const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
        if (toolCalls.length === 0) {
          // No tool calls -> final conversational answer (drives the turn).
          // A successful inference is a POSITIVE reachability confirmation
          // (WC-BC11): mark the model verified-reachable.
          deps.onReachable?.();
          const text = String(msg.content ?? "").trim();
          return text ? { reply: text } : {};
        }
        // Execute each tool through the BACKEND authority (dispatchConfigTool),
        // push results back, continue the loop. The model never applies anything.
        messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: toolCalls });
        const toolResults: unknown[] = [];
        for (const tc of toolCalls as Array<{ id?: string; function?: { name?: string; arguments?: string } }>) {
          const name = String(tc.function?.name ?? "");
          let args: Record<string, unknown> = {};
          try { args = JSON.parse(tc.function?.arguments ?? "{}") as Record<string, unknown>; } catch { /* bad args -> {} */ }
          let result: unknown;
          try {
            result = dispatchConfigTool(toolCtx, name, args);
          } catch (err) {
            result = { ok: false, code: "tool_error", reason: String(err instanceof Error ? err.message : err) };
          }
          const contentStr = typeof result === "string" ? result : JSON.stringify(result);
          toolResults.push({ tool_call_id: tc.id, role: "tool", content: contentStr.slice(0, 4000) });
        }
        messages.push(...toolResults);
      }
      // Loop exhausted without a final answer -> fail closed to Mode A voice.
      return {};
    } catch {
      // WC-BC11: an inference error is a REAL unreachability signal (B->A).
      deps.onUnreachable?.();
      return {}; // provider unavailable / dispatch error -> deterministic continuation
    }
  };
}

/** WC-BC16: a stable provider id derived from the endpoint (deterministic per
 *  baseUrl, so re-selecting a model from the same endpoint reuses the provider
 *  instead of duplicating it). */
export function wizardProviderId(baseUrl: string): string {
  const slug = baseUrl.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return "wizard-" + (slug || "provider");
}

/** WC-BC16: build the CONSUMED-STATE sink from the REAL settings store. When the
 *  wizard applies a select_model op, this propagates it so the model becomes the
 *  resolvable default the ordinary chat actually consumes (not just a row in the
 *  wizard's own store). PARTIAL update: existing providers/settings are preserved
 *  (the selection is added, never a full replacement). Fail-closed: an
 *  unresolvable model (no matching provider and no endpoint) is refused. */
export function buildModelSink(
  settings: SettingsStore,
): (input: { modelId: string; baseUrl?: string }) => { ok: boolean; code?: string; reason?: string } {
  return (input): { ok: boolean; code?: string; reason?: string } => {
    if (!input.modelId) return { ok: false, code: "bad_model", reason: "modello non indicato" };
    const s = settings.get();
    // WC-BC22: the user's EXPLICIT endpoint choice is respected EXACTLY. When
    // a baseUrl is indicated, ONLY a provider whose baseUrl matches is
    // eligible — a provider on a DIFFERENT endpoint that merely carries the
    // same model ID is NEVER a fallback (the user's endpoint choice is never
    // silently redirected). When NO baseUrl is indicated, a provider already
    // carrying this model is eligible (the pre-existing behaviour).
    let provider: (typeof s.providers)[number] | undefined;
    if (input.baseUrl) {
      provider = s.providers.find((p) => p.baseUrl === input.baseUrl);
      if (!provider) {
        provider = { id: wizardProviderId(input.baseUrl), name: "Modello collegato", baseUrl: input.baseUrl, models: [{ id: input.modelId }] };
      } else if (!provider.models.some((m) => m.id === input.modelId)) {
        provider = { ...provider, models: [...provider.models, { id: input.modelId }] };
      }
    } else {
      provider = s.providers.find((p) => p.models.some((m) => m.id === input.modelId));
      if (!provider) {
        return {
          ok: false,
          code: "model_unresolvable",
          reason: "il modello non è in nessun provider configurato e nessun endpoint è disponibile",
        };
      }
      if (!provider.models.some((m) => m.id === input.modelId)) {
        provider = { ...provider, models: [...provider.models, { id: input.modelId }] };
      }
    }
    settings.upsertProvider(provider);
    // Set the default model (PARTIAL update: other providers/settings preserved).
    const cur = settings.get();
    cur.default = { providerId: provider.id, modelId: input.modelId };
    settings.save(cur);
    return { ok: true };
  };
}

/** WC16 (REV-G-001-89): the CONSUMED-STATE sink for set_working_directory.
 *  Validates the directory (absolute + EXISTING directory — never an implicit
 *  mkdir of an arbitrary path) and persists it as the consumed workspace
 *  scope the gateway enforces (Settings.workspaceDir). PARTIAL update: other
 *  settings preserved. Fail-closed on every invalid input. */
export function buildWorkspaceSink(
  settings: SettingsStore,
): (input: { dir: string }) => { ok: boolean; code?: string; reason?: string } {
  return (input): { ok: boolean; code?: string; reason?: string } => {
    const dir = String(input?.dir ?? "").trim();
    // BC02 (REV-G-001-96 §2): an EMPTY target is an explicit REVOCATION
    // through the real administrative path: the consumed working-directory
    // authorization is REMOVED (the granted access is lost; the guard then
    // fails closed until an explicit re-authorization). It is NOT an error
    // and NOT a widening.
    if (!dir) {
      const cur = settings.get();
      delete cur.workspaceDir;
      settings.save(cur);
      return { ok: true };
    }
    if (!isAbsolute(dir)) return { ok: false, code: "relative_dir", reason: "la cartella deve essere un percorso assoluto" };
    let st;
    try { st = statSync(dir); } catch { return { ok: false, code: "dir_missing", reason: "la cartella indicata non esiste: " + dir }; }
    if (!st.isDirectory()) return { ok: false, code: "not_a_dir", reason: "il percorso indicato non è una cartella: " + dir };
    const cur = settings.get();
    cur.workspaceDir = resolve(dir);
    settings.save(cur);
    return { ok: true };
  };
}

/** WC-BC17: derive the restart change kind from the BACKEND — the operations
 *  the wizard actually applied — NEVER from a client-supplied value. A model
 *  selection reloads the provider; a capability toggle is a live permission
 *  re-evaluation; a working-directory change is constructor config. The
 *  STRONGEST required strategy wins. Returns null when nothing applicable was
 *  applied (the restart is then refused: there is no change to restart for). */
function deriveChangeKind(ops: readonly ConfigOp[]): ConfigChangeKind | null {
  const strength: Record<ConfigChangeKind, number> = {
    name_preferences: 0,
    permissions: 1,
    model: 2,
    constructor_config: 3,
    runtime_update: 4,
    operating_system: 5,
  };
  let kind: ConfigChangeKind | null = null;
  let rank = -1;
  for (const op of ops) {
    let k: ConfigChangeKind;
    if (op.kind === "select_model") k = "model";
    else if (op.kind === "enable_capability" || op.kind === "disable_capability") k = "permissions";
    else if (op.kind === "set_working_directory") k = "constructor_config";
    else continue;
    if (strength[k] > rank) { rank = strength[k]; kind = k; }
  }
  return kind;
}

/** WC-BC17: whether a LIVE FOREIGN process holds the restore lock. Reads the
 *  REAL restore.lock from the data dir: a lock held by this process (the normal
 *  running gateway) or absent => no foreign owner; a lock held by another ALIVE
 *  pid => a foreign owner (ownership is NOT restored). Unreadable/dead => no
 *  foreign owner (fail-safe toward allowing, since a dead lock is recoverable). */
function foreignLiveOwner(dataDir: string): boolean {
  const file = restoreLockPath(dataDir);
  if (!existsSync(file)) return false;
  try {
    const record = JSON.parse(readFileSync(file, "utf8"));
    if (!record || typeof record.pid !== "number" || record.pid <= 0) return false;
    if (record.pid === process.pid) return false; // this process holds it (normal).
    process.kill(record.pid, 0); // throws if the pid is dead.
    return true; // alive + foreign.
  } catch {
    return false; // unreadable or dead: not a live foreign owner.
  }
}

/** WC-BC17: the DEFAULT production restart seam — strategy-aware and honest.
 *  Changes that are already effective (immediate / provider reload / live
 *  re-evaluation) need NO process restart and report ok. A genuine process
 *  restart (gateway / launcher) is delegated to an actual guarded re-exec. */
function defaultRestartSeam(lifecycle: RestartLifecycle | undefined, markHandoff?: () => void): RestartFn {
  return async (strategy: RestartStrategy): Promise<{ ok: boolean; reason?: string }> => {
    if (strategy === "immediate" || strategy === "provider_reload" || strategy === "live_reeval") {
      return { ok: true }; // the change is already effective; no process restart needed.
    }
    // gateway_restart / launcher_restart: an actual governed process restart.
    // WC-BC23: a process restart REQUIRES a governed lifecycle owner. Without
    // one the seam REFUSES (fail-closed) — it NEVER does a bare spawn+exit
    // that could leave the port / dataDir / ownership occupied for the
    // successor (which would then refuse to start on the held restore lock).
    if (!lifecycle) {
      return { ok: false, reason: "riavvio rifiutato: nessun lifecycle di processo governato disponibile (fail-closed)." };
    }
    try {
      markHandoff?.(); // a real async hand-off is now pending (concurrency signal).
      // WC-BC23: the GOVERNED STOP runs FIRST (release the port /
      // restore.lock / journal), so the successor starts from a clean state.
      const stop = await lifecycle.governedStop();
      if (!stop.ok) {
        return { ok: false, reason: "governed stop fallito: " + (stop.reason ?? stop.code ?? "motivo sconosciuto") };
      }
      const child = spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: "ignore" });
      child.unref();
      setTimeout(() => process.exit(0), 250).unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: "riavvio del processo non riuscito: " + String(err) };
    }
  };
}

export function attachWizard(rpc: RpcRouter, dataDir: string, deps: AttachWizardDeps = {}): { autoRecoverFromSettings: () => Promise<{ recovered: boolean; mode: "B" | "A"; reason?: string; attempted: boolean }> } {
  const store = new WizardConfigStore(dataDir);
  const settings = deps.settings;
  // WC-BC17: a REAL concurrency signal — set ONLY when the production seam has
  // initiated an asynchronous process-restart hand-off. The precondition observer
  // reads it so a SECOND restart arriving while one is handing off is refused;
  // the current restart never sees its own signal (the check runs before the
  // seam), so it never self-blocks.
  let restartHandoffPending = false;
  const productionSeam = defaultRestartSeam(deps.lifecycle, () => { restartHandoffPending = true; });
  // WC-BC05/BC11: the model availability is a REAL host signal. It combines
  // (a) config presence (a default model resolved in the settings store) with
  // (b) a VERIFIED REACHABILITY state. Config presence alone is NOT enough to
  // claim Mode B: A->B requires a POSITIVE confirmation (a successful probe or
  // a successful inference), and B->A is triggered by an ACTUAL inference
  // error. The reachability flag is updated only on real events (probe /
  // inference outcome), NEVER re-inferred on every render.
  // WC-BC12: the REAL provider probe seam. It probes the actual endpoint via
  // fetchProviderModels (the same primitive the dashboard uses). Fail-closed:
  // a missing baseUrl or a throwing fetch yields unreachable (never fabricated).
  const providerProbe: ProviderProbe = async (input: ProviderProbeInput): Promise<ProviderProbeResult> => {
    if (!input.baseUrl) {
      return { reachable: false, models: [], error: "Endpoint non indicato: il provider non risulta raggiungibile." };
    }
    try {
      const models = await fetchProviderModels(input.baseUrl, input.apiKey);
      return { reachable: true, models };
    } catch (e) {
      return { reachable: false, models: [], error: String(e instanceof Error ? e.message : e) };
    }
  };
  // WC-BC20: model availability is a SCOPED verification, never a shared
  // boolean. A positive confirmation is bound to the ACTUAL provider +
  // endpoint + model it verified, and is invalidated when the relevant
  // configuration changes. THREE distinct signals are tracked separately
  // (never conflated):
  //   - serverReachable: the probe reached the server (GET /models OK);
  //   - modelPresent: the SPECIFIC model was verified (list verdict);
  //   - inferenceVerified: a REAL inference round-trip succeeded (true),
  //     failed (false), or was never attempted under the current
  //     confirmation (null).
  // A probe of provider A can NEVER make a model on provider B available:
  // the scope binds the confirmation. Mode B requires a verification whose
  // scope MATCHES the currently resolved configuration, whose fingerprint
  // still matches (a relevant config change invalidates it), with
  // serverReachable && modelPresent && the inference not failed. An
  // inference error downgrades (B->A); the setup state is preserved.
  type VerificationRecord = {
    baseUrl: string;
    modelId: string;
    providerId?: string;
    fingerprint: string; // canonical config fingerprint ("unconfigured" when none resolved)
    serverReachable: boolean;
    modelPresent: boolean;
    inferenceVerified: boolean | null;
    verifiedAt: number;
  };
  let verification: VerificationRecord | null = null;
  const configFingerprint = (): string => {
    if (!settings) return "unconfigured";
    const resolved = settings.resolveDefault();
    if (!resolved) return "unconfigured";
    return canonicalHash({
      providerId: resolved.provider.id,
      baseUrl: resolved.baseUrl,
      modelId: resolved.model.id,
      effort: resolved.effort ?? null,
      hasKey: Boolean(resolved.apiKey),
    });
  };
  // A successful discovery is a POSITIVE confirmation scoped to the verified
  // endpoint + model (WC-BC11/BC20). It starts a NEW confirmation epoch: the
  // inference signal is untested (null) under it until an inference confirms
  // or fails.
  const markReachable = (input: { baseUrl: string; modelId: string; modelPresent: boolean }): void => {
    const resolved = settings ? settings.resolveDefault() : undefined;
    verification = {
      baseUrl: input.baseUrl,
      modelId: input.modelId,
      providerId: resolved ? resolved.provider.id : undefined,
      fingerprint: configFingerprint(),
      serverReachable: true,
      modelPresent: input.modelPresent,
      inferenceVerified: null,
      verifiedAt: Date.now(),
    };
  };
  // An inference outcome is the STRONGEST signal for the CURRENTLY resolved
  // configuration: success confirms it; a real inference error downgrades
  // (B->A) — the setup state is preserved, the verification simply stops
  // being a positive confirmation.
  const markInference = (ok: boolean): void => {
    if (!settings) return;
    const resolved = settings.resolveDefault();
    if (!resolved) return; // nothing resolved: nothing to confirm or downgrade
    const fp = configFingerprint();
    const current = verification;
    const matches =
      current !== null &&
      current.baseUrl === resolved.baseUrl &&
      current.modelId === resolved.model.id &&
      current.fingerprint === fp;
    if (ok) {
      verification =
        matches && current
          ? { ...current, inferenceVerified: true, verifiedAt: Date.now() }
          : {
              baseUrl: resolved.baseUrl,
              modelId: resolved.model.id,
              providerId: resolved.provider.id,
              fingerprint: fp,
              serverReachable: true,
              modelPresent: true,
              inferenceVerified: true,
              verifiedAt: Date.now(),
            };
    } else if (matches && current) {
      verification = { ...current, inferenceVerified: false, verifiedAt: Date.now() };
    }
  };
  // UI-W03 (REV-G-001-91): the SCOPED verification record for the CURRENTLY
  // resolved provider + endpoint + model (the same scope rules modelAvailable
  // applies). The frontend may claim "Inferenza verificata" ONLY when this
  // record says inferenceVerified === true; ABSENT/unscoped => no claim.
  const scopedVerification = (): VerificationRecord | null => {
    if (!settings) return null;
    const resolved = settings.resolveDefault();
    if (!resolved) return null;
    const rec = verification;
    if (!rec) return null;
    if (rec.baseUrl !== resolved.baseUrl) return null;
    if (rec.modelId !== resolved.model.id) return null;
    if (rec.providerId && rec.providerId !== resolved.provider.id) return null;
    if (rec.fingerprint !== "unconfigured" && rec.fingerprint !== configFingerprint()) return null;
    return rec;
  };
  // UI-W03: stamp the turn with the inference verdict from the REAL scoped
  // record (additive optional field; never fabricated when unknown).
  const withInferenceFlag = <T extends { modelInferenceVerified?: boolean }>(turn: T): T => {
    const rec = scopedVerification();
    if (rec && rec.inferenceVerified === true) turn.modelInferenceVerified = true;
    return turn;
  };

  const modelAvailable = (): boolean => {
    if (!settings) return false;
    const resolved = settings.resolveDefault();
    if (!resolved) return false; // no resolvable configuration => Mode A
    const rec = verification;
    if (!rec) return false; // no positive confirmation yet => Mode A
    // Scope binding: the verification must be for the CURRENT provider +
    // endpoint + model (a probe of provider A never enables provider B).
    if (rec.baseUrl !== resolved.baseUrl) return false;
    if (rec.modelId !== resolved.model.id) return false;
    if (rec.providerId && rec.providerId !== resolved.provider.id) return false;
    // Configuration version: a verification recorded against a configured
    // state is invalidated by a relevant configuration change.
    if (rec.fingerprint !== "unconfigured" && rec.fingerprint !== configFingerprint()) return false;
    // Distinct signals: server reachable AND model present AND inference not
    // failed. (null = never attempted under this confirmation: the discovery
    // confirmation stands on its own until an inference tests it.)
    return rec.serverReachable && rec.modelPresent && rec.inferenceVerified !== false;
  };
  // The conversation service is held by reference so `wizard.reset` can start a
  // FRESH session while the versioned config store (applied configuration) is
  // preserved. Handlers read `service` at call time, so a reset is picked up by
  // every subsequent call without re-registering the surface.
  // WC-BC10/BC13: the capability input is resolved ONCE here from the host
  // (gateway config) and shared by every service instance, so the agentic tools
  // and the governed flow see the SAME state.
  const capabilityInput = deps.capabilityInput ?? { composed: {} };
  // WC-BC15: the authority ceiling is PER OPERATOR, never a blanket grant. An
  // admin-authorized operator gets the configured (or default) wizard ceiling;
  // any OTHER identifiable operator gets an EMPTY ceiling (fail closed: writes
  // refuse rather than act). Identifiable context alone is NEVER admin
  // authorization. P17 composition: when p17Administration is enabled, an
  // operator is admin-authorized ONLY when their identity is in
  // hostAuthorizedIdentities (EMPTY => NO administration, fail closed —
  // AUTH-F02).
  const adminCeiling: AuthorityCeilingInput = deps.authorityCeiling ?? {
    operatorAuthorityKinds: new Set(WIZARD_OP_KINDS),
    grantedPermissions: new Set<string>(),
    sessionAllowedKinds: new Set(WIZARD_OP_KINDS),
  };
  const EMPTY_CEILING: AuthorityCeilingInput = {
    operatorAuthorityKinds: new Set<string>(),
    grantedPermissions: new Set<string>(),
    sessionAllowedKinds: new Set<string>(),
  };
  // WC-BC15/BC21: is this operator admin-authorized? Composed with P17 when
  // present. WC-BC21: the LIVE check (wired to the CURRENT administration
  // service) is the SOLE authority when present — re-evaluated at EVERY call so
  // a revocation (runtime OR durable) is honoured on an open connection.
  const isAdminAuthorized = (ctx: { admin?: boolean; deviceId?: string; sessionKey?: string }): boolean => {
    if (ctx.admin !== true) return false; // identifiable != admin authorization
    const p17 = deps.p17Administration;
    const live = deps.p17AuthorityCheck;
    if (p17 && p17.enabled === true) {
      if (live) {
        // WC-BC21: the LIVE authority — re-evaluated through the CURRENT
        // administration service (the effective set is re-resolved and
        // revocations honoured). A denial is fail-closed (NO implicit
        // re-enablement from the base host configuration).
        const res = live(ctx);
        return res.authorized === true;
      }
      // Legacy fallback (only when NO live check is wired): the static snapshot.
      const ids = p17.hostAuthorizedIdentities ?? [];
      // EMPTY => NO administration, fail closed (AUTH-F02). A non-empty list
      // authorizes ONLY the listed identities.
      return Boolean(ctx.sessionKey && ids.includes(ctx.sessionKey));
    }
    return true; // local bootstrap owner (admin ctx) authorized
  };
  const ceilingFor = (ctx: { admin?: boolean; deviceId?: string; sessionKey?: string }): AuthorityCeilingInput =>
    isAdminAuthorized(ctx) ? adminCeiling : EMPTY_CEILING;
  // WC-BC10: the agentic adapter's tool context is LATE-BOUND to the service
  // instance that owns it, so the tools dispatch through the SAME proposal
  // store + registry + ceiling the governed flow uses (one source of truth).
  // The service is created first; the adapter closes over a mutable reference
  // that is filled immediately after construction.
  const makeService = (ceiling: AuthorityCeilingInput): WizardService => {
    // Placeholder tool context, rebound right after the service exists.
    let svcRef: WizardService | null = null;
    const toolContext = (): ConfigToolContext =>
      svcRef
        ? svcRef.toolContext()
        : { registry: buildCapabilityRegistry(capabilityInput), ceiling, store: new ConfigProposalStore(() => Date.now()) };
    const svc = new WizardService({
      env: {
        workingDir: dataDir,
        workingDirWritable: true,
        modelAlreadyConfigured: modelAvailable(),
        restartPossible: true,
        now: Date.now(),
      },
      // WC-BC13: the REAL capability registry input from the gateway config.
      capabilityInput,
      // WC-BC12: the REAL provider probe seam so discovery probes the actual
      // endpoint (fail-closed when absent).
      providerProbe,
      // WC-BC16: the REAL consumed-state sink so a select_model apply actually
      // becomes the resolvable default the ordinary chat consumes. Absent
      // settings => no sink (the apply stays backward-compatible).
      modelSink: settings ? buildModelSink(settings) : undefined,
      // UI-BC05: real local capabilities for the folder-preview faculties.
      localCapabilities: deps.localCapabilities,
      // WC16 (REV-G-001-89): the REAL consumed-state sink for the working
      // directory, so a governed set_working_directory apply actually becomes
      // the scope the runtime enforces (Settings.workspaceDir). Absent
      // settings => no sink (the apply stays backward-compatible).
      workspaceSink: settings ? buildWorkspaceSink(settings) : undefined,
      // WC-BC05/BC10/BC11: the REAL AGENTIC model adapter + availability, wired
      // from the gateway's actual settings/dispatch. Absent settings => Mode A.
      // The reachability callbacks feed the REAL B->A (inference error) and
      // A->B (positive confirmation) signals — never re-inferred per render.
      modelAdapter: settings
        ? buildAgenticAdapter({ settings, toolContext, onReachable: () => markInference(true), onUnreachable: () => markInference(false) })
        : undefined,
      modelAvailable: modelAvailable(),
      authorityCeiling: ceiling,
      readConfigState: () => store.read(),
      persistConfig: store.persist,
      // WC-BC08: the pre-restart conditions are derived by the BACKEND from
      // the real host state — NEVER supplied by the client. The observer is
      // conservative and fail-closed: it reports the conditions it can
      // actually verify (persistence completed + no concurrent restart via the
      // restarter's own loop protection); anything it cannot verify stays
      // false-safe so an unverifiable restart refuses rather than proceeds.
      // WC-BC17: the restart seam is WIRED (never absent): an injected seam when
      // the host provides one, else the default strategy-aware production seam.
      restartSeam: deps.restartSeam ?? productionSeam,
      // WC-BC17: the preconditions are derived from REAL runtime observations,
      // NOT static values. Persistence = the real store integrity; ownership /
      // recovery = the real restore.lock (a live foreign owner blocks); the
      // concurrency signal = the real in-flight flag; journal / in-flight
      // effects use the host hooks when present, else the real persisted-state
      // integrity the wizard can verify (never a fabricated all-clear).
      restartPreState: () => ({
        // WC-BC23: the observer-driven conditions are reported ONLY by a host
        // observer that reads the REAL subsystem. ABSENT => the wizard does NOT
        // fabricate an "all clear": journal consistency FAILS CLOSED (false —
        // the wizard store's integrity is a PERSISTENCE signal, NOT journal
        // consistency; conflating them was the category error), and in-flight
        // effects FAIL CLOSED (true — the ABSENCE of an effects observer is
        // NEVER interpreted as the absence of incompatible effects). The
        // gateway wires real observers so production is not blanket-refused.
        inFlightEffectsIncompatible: deps.observeInFlightEffectsIncompatible
          ? deps.observeInFlightEffectsIncompatible()
          : true,
        journalConsistent: deps.observeJournalConsistent ? deps.observeJournalConsistent() : false,
        persistenceComplete: !store.corrupt,
        ownershipRestored: !foreignLiveOwner(dataDir),
        recoveryPossible: !foreignLiveOwner(dataDir),
        concurrentRestart: restartHandoffPending,
      }),
    });
    svcRef = svc; // late-bind: the agentic adapter's toolContext now resolves
    return svc;
  };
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
  // WC-BC15: sessions are keyed by operator identity AND carry that operator's
  // ceiling. Distinct admin operators (distinct sessionKeys) NEVER share a
  // session or a ceiling.
  const sessionFor = (key: string, ceiling: AuthorityCeilingInput): WizardService => {
    let svc = sessions.get(key);
    if (!svc) { svc = makeService(ceiling); sessions.set(key, svc); }
    return svc;
  };
  // WC-BC15: the operator key isolates admins PER SESSION (a fixed "admin" key
  // would let distinct admin operators share a session). Anonymous callers keep
  // a distinct "anonymous" key (read-side bootstrap only).
  const operatorKey = (ctx: { deviceId?: string; admin?: boolean; sessionKey?: string }): string =>
    ctx.admin
      ? `admin:${ctx.sessionKey ?? "bootstrap-token"}`
      : (ctx.sessionKey ?? ctx.deviceId ?? "anonymous");

  // WC-BC06: the WRITE side requires an authorized operator context. An
  // anonymous/unauthenticated caller is REFUSED (fail-closed) — the wizard is
  // reachable from Settings, but authorization is verified at the backend, not
  // merely by navigation. Read-side methods stay available (render/handleTurn
  // drive the deterministic bootstrap before any authority exists).
  // WC-BC15: the WRITE side requires an ADMIN-AUTHORIZED operator. Anonymous
  // callers, non-admin (device) operators, and P17-unauthorized admins are all
  // REFUSED (return null) — identifiable context alone is never admin
  // authorization. An authorized admin is keyed by operatorKey (admin:<session>)
  // so distinct admin operators never share a session.
  const requireOperator = (ctx: { deviceId?: string; admin?: boolean; sessionKey?: string }): string | null => {
    if (ctx.admin !== true) return null; // non-admin -> refuse writes
    if (!isAdminAuthorized(ctx)) return null; // P17-unauthorized admin -> refuse
    return operatorKey(ctx); // admin:<sessionKey> (isolated per admin session)
  };

  // WC-BC15: an operator-facing read (render/handleTurn/planConfig) is allowed
  // for ANY identified operator, and for an ANONYMOUS caller ONLY when the host
  // signals a verified LOCAL bootstrap (ownerlessBootstrap). Otherwise the
  // ownerless bootstrap conversation is REFUSED (fail closed) — ownerless
  // bootstrap is never available outside a verified local bootstrap.
  const isAnonymous = (ctx: { deviceId?: string; admin?: boolean; sessionKey?: string }): boolean =>
    ctx.admin !== true && !ctx.sessionKey && !ctx.deviceId;
  const ownerlessRefusal = (ctx: { deviceId?: string; admin?: boolean; sessionKey?: string }): { ok: false; code: string; reason: string } | null => {
    if (!isAnonymous(ctx)) return null; // identified operator -> allowed
    if (deps.ownerlessBootstrap === true) return null; // verified local bootstrap -> allowed
    return { ok: false, code: "ownerless_bootstrap_unavailable", reason: "configurazione senza proprietario disponibile solo durante un bootstrap locale verificato" };
  };

  rpc.set("wizard.render", (_p, ctx) => { const refusal = ownerlessRefusal(ctx); if (refusal) return refusal; const svc = sessionFor(operatorKey(ctx), ceilingFor(ctx)); refreshAvailability(svc); return withInferenceFlag(svc.render()); });
  rpc.set("wizard.handleTurn", async (p, ctx) => { const refusal = ownerlessRefusal(ctx); if (refusal) return refusal; const svc = sessionFor(operatorKey(ctx), ceilingFor(ctx)); refreshAvailability(svc); return withInferenceFlag(await svc.handleTurn(p?.input ?? null)); });
  // WC-BC11/BC12: discovery probes the REAL provider. A successful probe of a
  // reachable endpoint is a POSITIVE reachability confirmation (A->B); a failed
  // probe leaves the state untouched (fail-closed, no fabricated reachability).
  // WC-BC19: the handler MUST await the asynchronous discovery — the old
  // synchronous call returned a Promise whose .probe was undefined, so the
  // internal reachability confirmation was silently SKIPPED while the client
  // still received a correct result. WC-BC20: the positive confirmation is
  // SCOPED to the verified endpoint + model (never a shared boolean).
  rpc.set("wizard.discover", async (p, ctx) => {
    // WC-BC21: discovery applies the SAME read-side discipline as the other
    // reads — an anonymous caller is REFUSED unless the host signals a verified
    // local bootstrap, and the operator's OWN session + ceiling are used (never
    // a fixed shared key with a deny-all ceiling).
    const refusal = ownerlessRefusal(ctx);
    if (refusal) return refusal;
    const input = (p ?? {}) as DiscoveryInput;
    const result = await sessionFor(operatorKey(ctx), ceilingFor(ctx)).discoverProviders(input);
    if (result && result.probe && result.probe.reachable === true) {
      const baseUrl = typeof input.baseUrl === "string" ? input.baseUrl : "";
      const requestedModel = typeof input.model === "string" ? input.model : "";
      // WC-BC20: modelPresent is the SPECIFIC model verdict (the selected
      // model verified available, or present in the fetched list) — never
      // "the list is non-empty" as a proxy for a model's suitability.
      const modelPresent = requestedModel
        ? result.selectedVerification?.available === true || result.probe.models.includes(requestedModel)
        : result.probe.models.length > 0;
      markReachable({ baseUrl, modelId: requestedModel, modelPresent });
    }
    return result;
  });
  rpc.set("wizard.capabilities", (_p, ctx) => {
    // WC-BC21: the SAME read-side discipline as the other reads (ownerless
    // gate + the operator's own session + ceiling).
    const refusal = ownerlessRefusal(ctx);
    if (refusal) return refusal;
    return sessionFor(operatorKey(ctx), ceilingFor(ctx)).getCapabilities();
  });
  // WC-BC14: the configuration PLAN. In Mode B the plan comes from the MODEL's
  // reasoning (the recorded model proposal); in Mode A it falls back to the
  // deterministic ops supplied by the caller. The browser never builds an
  // authoritative admin plan in Mode B — the backend returns the model-derived
  // plan and validates it through the ceiling at propose time.
  rpc.set("wizard.planConfig", (p, ctx) => {
    const refusal = ownerlessRefusal(ctx);
    if (refusal) return refusal;
    const svc = sessionFor(operatorKey(ctx), ceilingFor(ctx));
    refreshAvailability(svc);
    const modelPlan = svc.modelPlan;
    if (modelPlan) {
      return { source: "model", plan: modelPlan };
    }
    return { source: "deterministic", ops: Array.isArray(p?.ops) ? p.ops : [] };
  });
  rpc.set("wizard.propose", (p, ctx) => {
    const op = requireOperator(ctx);
    if (!op) return { ok: false, code: "unauthorized", reason: "operatore non autorizzato alla configurazione" };
    return sessionFor(op, ceilingFor(ctx)).proposeConfig(Array.isArray(p?.ops) ? p.ops : []);
  });
  rpc.set("wizard.preview", (p, ctx) => {
    const op = requireOperator(ctx);
    if (!op) return { ok: false, code: "unauthorized", reason: "operatore non autorizzato alla configurazione" };
    return sessionFor(op, ceilingFor(ctx)).previewConfig(p?.proposal);
  });
  rpc.set("wizard.apply", (p, ctx) => {
    const op = requireOperator(ctx);
    if (!op) return { ok: false, code: "unauthorized", reason: "operatore non autorizzato alla configurazione" };
    return sessionFor(op, ceilingFor(ctx)).applyConfig(p?.proposal, p?.preview);
  });
  // WC-BC22: re-derive the CONSUMED state (the SettingsStore projection) from
  // the AUTHORITATIVE governed record (WizardConfigStore.appliedOps). A process
  // interruption BETWEEN the registry write and the projection write can leave
  // the two divergent; this converges them (idempotent: when they already agree
  // the re-derivation is a no-op). Requires an authorized operator (it writes
  // the consumed state), mirroring the write-side discipline.
  rpc.set("wizard.reconcile", (_p, ctx) => {
    const op = requireOperator(ctx);
    if (!op) return { ok: false, code: "unauthorized", reason: "operatore non autorizzato alla riconciliazione" };
    return sessionFor(op, ceilingFor(ctx)).reconcileConsumedState();
  });
  // WC-BC08/BC17: the client requests a restart; the BACKEND derives BOTH the
  // pre-restart conditions (from the real host state) AND the change kind (from
  // the operations the wizard actually applied). A client-supplied changeKind or
  // precondition is IGNORED — the backend is the sole authority. Fail-closed:
  // with no applicable applied change there is nothing to restart for.
  rpc.set("wizard.restart", async (_p, ctx) => {
    const op = requireOperator(ctx);
    if (!op) return { ok: false, code: "unauthorized", reason: "operatore non autorizzato alla configurazione" };
    const svc = sessionFor(op, ceilingFor(ctx));
    // WC-BC17: derive the change kind from the REAL applied operations.
    let appliedOps: ConfigOp[];
    try {
      appliedOps = store.read().appliedOps;
    } catch {
      return { ok: false, code: "store_unreadable", reason: "lo stato applicato non è leggibile (store corrotto); riavvio rifiutato." };
    }
    const changeKind = deriveChangeKind(appliedOps);
    if (!changeKind) {
      return {
        ok: false,
        code: "no_applied_changes",
        reason: "nessuna modifica applicata che richieda un riavvio; riavvio non necessario.",
      };
    }
    // WC-BC23: the restart is now ASYNC (the governed lifecycle performs a
    // governed stop -> resource release -> start). The result carries the
    // EXPLICIT lifecycle phases (change applied / restart required / restart
    // started / gateway reachable again / configuration operationally
    // verified) — never conflated.
    return svc.restart(changeKind);
  });
  // Restart the conversational setup from the beginning. The applied
  // configuration store is intentionally preserved (revocation lives in the
  // governed surface, not here); only the conversation session is fresh.
  rpc.set("wizard.reset", (_p, ctx) => {
    const key = operatorKey(ctx);
    sessions.delete(key);
    return sessionFor(key, ceilingFor(ctx)).render();
  });

  // REV-G-001-90 §3 (CONTINUITY): a user who already configured the model must
  // be able to REOPEN OI and start conversing directly — no re-onboarding, no
  // re-entering the endpoint, no re-selecting the model. The gateway fires this
  // hook ONCE at boot (fire-and-forget): a LIMITED probe (4s cap) of the
  // RESOLVED provider re-establishes the scoped positive confirmation (Mode B)
  // through the SAME markReachable path a user-driven discovery uses.
  // Fail-closed end to end: absent settings / no resolved default / probe
  // failure / model absent => stays in deterministic Mode A; nothing is
  // fabricated, the setup state is preserved.
  const autoRecoverFromSettings = async (): Promise<{ recovered: boolean; mode: "B" | "A"; reason?: string; attempted: boolean }> => {
    if (!settings) return { recovered: false, mode: "A", reason: "settings store absent", attempted: false };
    const resolved = settings.resolveDefault();
    if (!resolved) return { recovered: false, mode: "A", reason: "no resolved default model", attempted: false };
    const baseUrl = resolved.baseUrl;
    const modelId = resolved.model.id;
    let probe: ProviderProbeResult;
    try {
      probe = await Promise.race([
        providerProbe({ baseUrl, apiKey: resolved.apiKey }),
        new Promise<ProviderProbeResult>((res) => setTimeout(() => res({ reachable: false, models: [], error: "limited probe timeout (4s)" }), 4000)),
      ]);
    } catch (e) {
      return { recovered: false, mode: "A", reason: String(e instanceof Error ? e.message : e), attempted: true };
    }
    if (!probe.reachable) return { recovered: false, mode: "A", reason: probe.error ?? "provider unreachable", attempted: true };
    if (!probe.models.includes(modelId)) return { recovered: false, mode: "A", reason: "model not present at endpoint", attempted: true };
    markReachable({ baseUrl, modelId, modelPresent: true });
    return { recovered: true, mode: "B", attempted: true };
  };

  return { autoRecoverFromSettings };

}
