// WC01 — AUTHORITATIVE CAPABILITY REGISTRY (ALPHA-WC01, REV-G-001-81).
//
// Gives the Wizard Chat (and any governed consumer) an AUTHORITATIVE,
// host-derived description of every product capability, so the assistant can
// explain, verify and propose configuration WITHOUT inventing availability.
//
// FROZEN PRINCIPLES (REV-G-001-81 §4 ALPHA-WC01):
//   * HOST-PROVIDED — NEVER derived from message content or model output.
//   * SCHEMA PRESENCE != USABILITY. Each capability combines: implementation
//     available (installed) + persistent config (configured) + dependencies +
//     runtime state (operational) + current permissions + operational checks.
//   * PURE + DETERMINISTIC, no I/O. Fail-closed: a missing signal resolves to
//     a NON operational state, never an optimistic one.
//   * SEAM PATTERN (additive, reversible). Standalone module; does NOT modify
//     the Gateway baseline. Wiring happens in later tranches (WC03/WC05).
//   * SECRET-FREE. No credentials, tokens, pairing keys, QR or personal data.
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO constructor
// parameter properties. Pure ESM TypeScript. Adds NO new authority surface.

// ============================================================================
// TYPES
// ============================================================================

/** Functional area a capability belongs to (canonical; no double counting). */
export type CapabilityCategory =
  | "runtime" | "identity" | "authority" | "persistence" | "recovery"
  | "delegation" | "administration" | "memory" | "continuity"
  | "automation" | "models" | "channels" | "network" | "integration"
  | "interface" | "diagnostics";

/**
 * Derived summary state (REV-G-001-81 §4 columns Installata/Configurata/
 * Operativa + the "Sospeso" modifier). Fail-closed ordering.
 */
export type CapabilityState =
  | "operational"   // installed + configured + deps + permissions + checks, not suspended
  | "configured"    // configured but NOT operational (missing dep/permission/check)
  | "installed"     // implementation present but NOT configured
  | "suspended"     // explicitly suspended at runtime
  | "unavailable";  // implementation not present in this installation

/** A host-side probe that can confirm a capability actually works. */
export interface CapabilityCheck {
  id: string;
  description: string; // user-facing (Italian)
}

/** STATIC catalogue entry. `installed` is a codebase fact, not runtime. */
export interface CapabilityDef {
  id: string;                    // canonical id, unique (ALPHA-BC02)
  name: string;                  // user-facing (Italian)
  description: string;            // user-facing, jargon-free (Italian)
  oneLiner: string;               // compact model-context summary
  category: CapabilityCategory;
  installed: boolean;             // implementation shipped here?
  dependencies: string[];         // capability ids that must be OPERATIONAL
  requiresPermissions: string[];  // permission ids required
  checks: CapabilityCheck[];      // available operational checks
  configuredBy: string;           // user-facing "how it gets configured"
  gate: string;                   // GatewayConfig gate name (documentation)
}

/** A capability with its derived runtime state. */
export interface Capability extends CapabilityDef {
  configured: boolean;
  operational: boolean;
  state: CapabilityState;
  stateReason: string;            // user-facing reason (Italian), no secrets
}

/** Compact representation for the model context (~500 token budget, §5). */
export interface CompactCapability {
  id: string;
  name: string;
  oneLiner: string;
  state: CapabilityState;
}

/** Full registry: complete catalogue + compact index + lookup map. */
export interface CapabilityRegistry {
  capabilities: Capability[];
  byId: Record<string, Capability>;
  compactIndex: CompactCapability[];
  generatedAt: number;
}

/**
 * RUNTIME INPUT — the host provides the ACTUAL state; the ONLY place runtime
 * facts enter. MISSING signal => fail-closed (not satisfied), never optimistic.
 */
export interface CapabilityRuntimeInput {
  composed: Record<string, boolean>;        // capability id -> composed/configured
  permissions?: Record<string, boolean>;   // permission id -> granted
  checkResults?: Record<string, boolean>;  // check id -> passed
  suspended?: Record<string, boolean>;     // capability id -> suspended
  now?: number;                            // optional deterministic timestamp
}

// ============================================================================
// CANONICAL CAPABILITY DEFINITIONS (authoritative catalogue)
// ============================================================================
// Source: REV-G-001-80 §3 ALPHA-BC03 + GatewayConfig schema + ALPHA-A matrix.
// Canonical ids (ALPHA-BC02: no double counting). Italian, jargon-free strings.

export const CAPABILITY_DEFS: readonly CapabilityDef[] = [
  {
    id: "runtime.governed",
    name: "Assistente personale",
    description:
      "Il percorso di conversazione principale: ogni turno viaggia con identità e autorità verificate, così sai sempre chi parla e cosa può fare.",
    oneLiner: "Conversazione con identità e autorità verificate a ogni turno.",
    category: "runtime",
    installed: true,
    dependencies: [],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Attivo nel profilo alpha-governed all'avvio.",
    gate: "presenceGoverned",
  },
  {
    id: "identity.device",
    name: "Dispositivi affidabili",
    description:
      "Ogni dispositivo (PC, telefono, tablet) si collega solo con un abbinamento verificato. Se revoci un dispositivo, l'accesso si chiude subito, anche dalle connessioni già aperte.",
    oneLiner: "Dispositivi collegati solo con abbinamento verificato e revocabile.",
    category: "identity",
    installed: true,
    dependencies: ["runtime.governed"],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Si attiva quando l'identità dei dispositivi è governata.",
    gate: "deviceGoverned",
  },
  {
    id: "authority.dispatch",
    name: "Controllo delle azioni",
    description:
      "Ogni azione richiesta da un modello o da un dispositivo passa da un controllo di autorità: viene eseguita solo se l'autorità corrente lo consente.",
    oneLiner: "Ogni azione passa da un controllo di autorità prima di essere eseguita.",
    category: "authority",
    installed: true,
    dependencies: ["runtime.governed"],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Attivo di base nel percorso governato.",
    gate: "presenceGoverned",
  },
  {
    id: "persistence.durable",
    name: "Memoria delle azioni",
    description:
      "Le azioni che modificano in modo durevole il tuo ambiente sono registrate in un journal persistente: se qualcosa si interrompe, il sistema sa cosa era in corso e può riprendersi in modo coerente.",
    oneLiner: "Registro durevole delle azioni per riprendersi dopo un'interruzione.",
    category: "persistence",
    installed: true,
    dependencies: [],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Attiva di base nel percorso governato.",
    gate: "core",
  },
  {
    id: "recovery.reconciliation",
    name: "Recupero e riconciliazione",
    description:
      "Dopo uno spegnimento anomalo o un errore, OI riallaccia lo stato persistente e le azioni in corso, senza perdere né duplicare lavoro.",
    oneLiner: "Dopo un'interruzione ricostruisce lo stato senza perdere lavoro.",
    category: "recovery",
    installed: true,
    dependencies: ["persistence.durable"],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Attiva di base nel percorso governato.",
    gate: "core",
  },
  {
    id: "ordis.delegation",
    name: "Missioni e delega",
    description:
      "Puoi affidare a OI attività più lunghe (missioni) e delegarne parti ad assistenti dedicati, con un perimetro di autorità limitato e reversible.",
    oneLiner: "Affida attività lunghe a OI o delega parti ad assistenti dedicati.",
    category: "delegation",
    installed: true,
    dependencies: ["runtime.governed"],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Si attiva con l'integrazione Ordis (delega persistita).",
    gate: "ordisGoverned",
  },
  {
    id: "administration.p17",
    name: "Amministrazione e permessi",
    description:
      "Gestisci chi può fare cosa: identità, associazioni e permessi sono amministrati in un unico punto, con anteprima delle modifiche e revoca.",
    oneLiner: "Gestione centralizzata di identità, associazioni e permessi.",
    category: "administration",
    installed: true,
    dependencies: ["runtime.governed"],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Si attiva con l'amministrazione governata.",
    gate: "p17Administration",
  },
  {
    id: "authority.revocation",
    name: "Revoca durevole",
    description:
      "Quando revochi un operatore o un permesso, la revoca è durevole: sopravvive al riavvio e non può essere annullata da uno stato vecchio.",
    oneLiner: "Le revoca sopravvivono al riavvio e non sono annullabili da stati vecchi.",
    category: "authority",
    installed: true,
    dependencies: ["administration.p17"],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Si attiva con la revoca amministrativa durevole.",
    gate: "p17Administration",
  },
  {
    id: "identity.p19a",
    name: "Identità personale",
    description:
      "Le tue identità (PC, telefono, altri dispositivi) possono essere associate in modo esplicito: una persona può usare OI da dispositivi diversi mantenendo identità distinte e revocabili.",
    oneLiner: "Identità personale associate tra dispositivi, distinte e revocabili.",
    category: "identity",
    installed: true,
    dependencies: ["administration.p17"],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Si attiva con il registro identità personale.",
    gate: "p19Persona",
  },
  {
    id: "continuity.p19b",
    name: "Continuità tra dispositivi",
    description:
      "Puoi riprendere la stessa missione da un dispositivo diverso, se la tua identità è associata e autorizzata. L'associazione è necessaria ma non basta: decide sempre l'autorità corrente.",
    oneLiner: "Riprendi la stessa missione da un altro dispositivo, con identità verificata.",
    category: "continuity",
    installed: true,
    dependencies: ["identity.p19a"],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Attiva dopo l'accettazione della continuità cross-device.",
    gate: "p19Persona",
  },
  {
    id: "memory.governed",
    name: "Memoria personale",
    description:
      "OI può ricordare informazioni che decidi di affidargli, isolate per te e revocabili. La memoria è consultabile e cancellabile; non contiene segreti.",
    oneLiner: "Ricorda ciò che gli affidi, in modo isolate e revocabile.",
    category: "memory",
    installed: true,
    dependencies: ["runtime.governed"],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Attiva secondo disponibilità nel profilo governato.",
    gate: "core",
  },
  {
    id: "automation.scheduler",
    name: "Promemoria e attività programmate",
    description:
      "Puoi programmare attività o messaggi ricorrenti. OI le esegue agli orari deciso, con un'autorizzazione limitata a questo scopo.",
    oneLiner: "Programma attività o messaggi ricorrenti.",
    category: "automation",
    installed: true,
    dependencies: [],
    requiresPermissions: ["automation.schedule"],
    checks: [],
    configuredBy: "Disponibile con autorizzazione; si gestisce dalle impostazioni.",
    gate: "core",
  },
  {
    id: "automation.minions",
    name: "Assistenti dedicati",
    description:
      "OI può affidare sotto-compiti ad assistenti dedicati (minions) che lavorano in parallelo, entro il perimetro di autorità che gli hai concesso.",
    oneLiner: "Affida sotto-compiti ad assistenti dedicati in parallelo.",
    category: "automation",
    installed: true,
    dependencies: [],
    requiresPermissions: ["automation.delegate"],
    checks: [],
    configuredBy: "Disponibile con autorizzazione di delega.",
    gate: "core",
  },
  {
    id: "models.provider",
    name: "Modello di intelligenza artificiale",
    description:
      "Il modello che dà voce a OI. Puoi collegare un provider cloud (OpenAI, OpenRouter) o un modello locale. È opzionale: OI funziona anche senza, con le funzionalità deterministiche.",
    oneLiner: "Il modello che dà voce a OI; opzionale, cloud o locale.",
    category: "models",
    installed: true,
    dependencies: [],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Si configura dal wizard: provider cloud o endpoint locale.",
    gate: "models.provider",
  },
  {
    id: "models.local",
    name: "Modello locale",
    description:
      "Collega un modello che gira sul tuo computer o su un server che indichi (Ollama, LM Studio, vLLM o endpoint compatibile OpenAI). I dati restano tuoi.",
    oneLiner: "Modello che gira sul tuo computer o su un server autorizzato.",
    category: "models",
    installed: true,
    dependencies: [],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Rilevamento dei servizi locali + endpoint manuale.",
    gate: "models.local",
  },
  {
    id: "channels.whatsapp",
    name: "WhatsApp",
    description:
      "Collega OI a WhatsApp per parlarti da quel canale. Disponibilità: inizialmente non configurato; la configurazione richiede il tuo consenso esplicito.",
    oneLiner: "Parla con OI da WhatsApp (richiede configurazione esplicita).",
    category: "channels",
    installed: true,
    dependencies: ["runtime.governed"],
    requiresPermissions: [],
    checks: [{ id: "whatsapp.transport.status", description: "Verifica che il trasporto WhatsApp sia attivo e connesso." }],
    configuredBy: "Si configura collegando l'account WhatsApp con consenso esplicito.",
    gate: "whatsappTransport",
  },
  {
    id: "channels.telegram",
    name: "Telegram",
    description:
      "Collega OI a Telegram. Richiede un bot token inserito in modo sicuro (mai nel contenuto della conversazione) e il tuo consenso.",
    oneLiner: "Parla con OI da Telegram (richiede bot token sicuro).",
    category: "channels",
    installed: true,
    dependencies: ["runtime.governed"],
    requiresPermissions: [],
    checks: [{ id: "telegram.bot.status", description: "Verifica che il bot Telegram sia connesso." }],
    configuredBy: "Si configura con un bot token inserito in modo sicuro.",
    gate: "telegram",
  },
  {
    id: "network.overlay",
    name: "Accesso remoto",
    description:
      "Permette di raggiungere OI fuori dalla rete locale. Disabilitato di default: si abilita solo con consenso esplicito, senza installazione automatica di VPN o modifiche al firewall.",
    oneLiner: "Accesso fuori dalla rete locale, solo con consenso esplicito.",
    category: "network",
    installed: true,
    dependencies: [],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Disabilitato finché non dai consenso esplicito.",
    gate: "overlay",
  },
  {
    id: "integration.obsidian",
    name: "Note (Obsidian)",
    description:
      "Integrazione opzionale per leggere e scrivere note in una cartella che indichi tu. L'assenza di questa integrazione non impedisce avvio di OI.",
    oneLiner: "Integrazione opzionale per le tue note in una cartella scelta.",
    category: "integration",
    installed: true,
    dependencies: [],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Integrazione opzionale: indica la cartella delle note.",
    gate: "integration.obsidian",
  },
  {
    id: "persistence.backup",
    name: "Backup",
    description:
      "Copie di sicurezza dei tuoi dati, con frequenza e conservazione che scegli tu. I dati persistenti vivono separati dall'installazione.",
    oneLiner: "Copie di sicurezza dei tuoi dati, configurabili.",
    category: "persistence",
    installed: true,
    dependencies: [],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Si attiva dalle impostazioni (frequenza e conservazione).",
    gate: "backup",
  },
  {
    id: "interface.dashboard",
    name: "Dashboard dei permessi",
    description:
      "Una schermata dove vedi e gestisci chi può fare cosa: identità, associazioni e autorizzazioni correnti, con revoca.",
    oneLiner: "Vedi e gestisci chi può fare cosa, con revoca.",
    category: "interface",
    installed: true,
    dependencies: ["administration.p17"],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Si attiva con l'amministrazione governata.",
    gate: "p16Dashboard",
  },
  {
    id: "diagnostics.export",
    name: "Report per il supporto",
    description:
      "Esportazione diagnostica utilizzabile dai tester: un report utile per il supporto tecnico senza expose automaticamente conversazioni private o credenziali (i segreti sono redatti).",
    oneLiner: "Report diagnostico esportabile, con segreti redatti.",
    category: "diagnostics",
    installed: false,
    dependencies: [],
    requiresPermissions: [],
    checks: [],
    configuredBy: "Sarà disponibile nella tranche Alpha-R04 (redaction segreti).",
    gate: "diagnostics.export",
  },
];

// ============================================================================
// DERIVATION
// ============================================================================

/**
 * Build the authoritative registry from the static catalogue + runtime input.
 * PURE + DETERMINISTIC (no I/O). Fail-closed: a missing/unknown signal (dep,
 * permission, check, composed flag) resolves to a NON operational state.
 *
 * Operational resolution uses a fixpoint iteration so nested dependencies
 * (A needs B, B needs C) settle correctly; a dependency cycle simply never
 * reaches operational (fail-closed), it does NOT hang or optimistic-grant.
 */
export function buildCapabilityRegistry(input: CapabilityRuntimeInput): CapabilityRegistry {
  const composed = input.composed ?? {};
  const permissions = input.permissions ?? {};
  const checkResults = input.checkResults ?? {};
  const suspended = input.suspended ?? {};

  // Phase 1 — base records (installed is a static codebase fact; configured
  // comes from the host-provided composed map).
  const caps: Capability[] = CAPABILITY_DEFS.map((def) => ({
    ...def,
    configured: composed[def.id] === true,
    operational: false,
    state: "unavailable" as CapabilityState,
    stateReason: "",
  }));
  const byId: Record<string, Capability> = {};
  for (const c of caps) byId[c.id] = c;

  // Phase 2 — operational fixpoint.
  for (let iter = 0; iter < 32; iter++) {
    let changed = false;
    for (const c of caps) {
      const isSuspended = suspended[c.id] === true;
      let op = false;
      if (c.installed && c.configured && !isSuspended) {
        const depsOk = c.dependencies.every((d) => byId[d] !== undefined && byId[d].operational === true);
        const permsOk = c.requiresPermissions.every((p) => permissions[p] === true);
        const checksOk = c.checks.every((ch) => checkResults[ch.id] === true);
        op = depsOk && permsOk && checksOk;
      }
      if (c.operational !== op) { c.operational = op; changed = true; }
    }
    if (!changed) break;
  }

  // Phase 3 — derived state + user-facing reason (Italian, no secrets).
  for (const c of caps) {
    const isSuspended = suspended[c.id] === true;
    if (!c.installed) {
      c.state = "unavailable";
      c.stateReason = "Implementazione non disponibile in questa installazione.";
    } else if (!c.configured) {
      c.state = "installed";
      c.stateReason = "Non configurata. " + c.configuredBy;
    } else if (isSuspended) {
      c.state = "suspended";
      c.stateReason = "Sospesa al momento.";
    } else if (c.operational) {
      c.state = "operational";
      c.stateReason = "Operativa.";
    } else {
      c.state = "configured";
      const missingDeps = c.dependencies.filter((d) => byId[d] === undefined || byId[d].operational !== true);
      const missingPerms = c.requiresPermissions.filter((p) => permissions[p] !== true);
      const failedChecks = c.checks.filter((ch) => checkResults[ch.id] !== true);
      const parts: string[] = [];
      if (missingDeps.length) {
        parts.push("dipende da: " + missingDeps.map((d) => (byId[d] ? byId[d].name : d)).join(", ") + " (non ancora operative)");
      }
      if (missingPerms.length) parts.push("richiede autorizzazioni: " + missingPerms.join(", "));
      if (failedChecks.length) parts.push("verifica non superata: " + failedChecks.map((ch) => ch.description).join("; "));
      c.stateReason = parts.length > 0 ? parts.join(". ") + "." : "Non ancora operativa.";
    }
  }

  const compactIndex: CompactCapability[] = caps.map((c) => ({
    id: c.id,
    name: c.name,
    oneLiner: c.oneLiner,
    state: c.state,
  }));

  return {
    capabilities: caps,
    byId,
    compactIndex,
    generatedAt: input.now ?? 0,
  };
}

/**
 * Convenience helper: derive a PARTIAL `composed` map from a GatewayConfig /
 * loadConfig snapshot, for the config-driven gates. The Gateway remains the
 * authoritative source (it merges this with its real composed-service state +
 * Settings for models/obsidian/diagnostics). A gate that is ABSENT/false here
 * yields NO entry => the capability stays "installed" (fail-closed), never
 * optimistic.
 *
 * This helper performs NO privilege granting and NO side effects; it only
 * READS config flags into a descriptive map.
 */
export interface ConfigLikeForRegistry {
  presenceGoverned?: boolean;
  deviceGoverned?: boolean;
  ordisGoverned?: boolean;
  p16Dashboard?: { enabled?: boolean } | null;
  p17Administration?: { enabled?: boolean; durableOperatorRevocation?: boolean } | null;
  p19Persona?: { enabled?: boolean } | null;
  whatsappTransport?: { enabled?: boolean } | null;
  telegram?: { developmentOnly?: boolean } | null;
  overlay?: string | null;
  backup?: { enabled?: boolean } | null;
}

export function deriveConfiguredFromGatewayConfig(config: ConfigLikeForRegistry): Record<string, boolean> {
  const composed: Record<string, boolean> = {};
  const governed = config.presenceGoverned === true;
  if (governed) {
    composed["runtime.governed"] = true;
    composed["authority.dispatch"] = true;
    composed["persistence.durable"] = true;
    composed["recovery.reconciliation"] = true;
    composed["memory.governed"] = true;
  }
  if (config.deviceGoverned === true) composed["identity.device"] = true;
  if (config.ordisGoverned === true) composed["ordis.delegation"] = true;
  const p17 = config.p17Administration;
  if (p17 && p17.enabled === true) {
    composed["administration.p17"] = true;
    if (p17.durableOperatorRevocation === true) composed["authority.revocation"] = true;
  }
  const p19 = config.p19Persona;
  if (p19 && p19.enabled === true) {
    composed["identity.p19a"] = true;
    composed["continuity.p19b"] = true;
  }
  const dash = config.p16Dashboard;
  if (dash && dash.enabled === true) composed["interface.dashboard"] = true;
  const wa = config.whatsappTransport;
  if (wa && wa.enabled === true) composed["channels.whatsapp"] = true;
  const tg = config.telegram;
  if (tg && tg.developmentOnly === true) composed["channels.telegram"] = true;
  if (config.overlay !== undefined && config.overlay !== null && config.overlay !== "off") composed["network.overlay"] = true;
  const bk = config.backup;
  if (bk && bk.enabled === true) composed["persistence.backup"] = true;
  composed["automation.scheduler"] = true;
  composed["automation.minions"] = true;
  return composed;
}

// ============================================================================
// QUERY FUNCTIONS (consumed by the WC05 configuration tools)
// ============================================================================

/** Full description of one capability. Undefined => unknown id (the model must
 *  NOT invent availability for unknown ids). */
export function describeCapability(registry: CapabilityRegistry, id: string): Capability | undefined {
  return registry.byId[id];
}

/** Structured availability result for check_availability. */
export interface AvailabilityResult {
  available: boolean;
  state: CapabilityState;
  reason: string;
  missingDependencies: string[];
}

/**
 * Verify whether a capability is actually available. Fail-closed: an unknown
 * id => available:false (never optimistic). missingDependencies are recomputed
 * from the registry; permission/check shortfalls are reflected in `reason`.
 */
export function checkAvailability(registry: CapabilityRegistry, id: string): AvailabilityResult {
  const cap = registry.byId[id];
  if (cap === undefined) {
    return {
      available: false,
      state: "unavailable",
      reason: "Capacità non riconosciuta: disponibilità da non inventare.",
      missingDependencies: [],
    };
  }
  const missingDependencies = cap.dependencies.filter((d) => {
    const dep = registry.byId[d];
    return dep === undefined || dep.operational !== true;
  });
  return {
    available: cap.operational === true,
    state: cap.state,
    reason: cap.stateReason,
    missingDependencies,
  };
}

/** Filter options for listCapabilities. */
export interface ListCapabilitiesOptions {
  category?: CapabilityCategory;
  state?: CapabilityState;
  /** Exclude capabilities whose implementation is not available. */
  onlyAvailableImplementation?: boolean;
}

/** List capabilities, optionally filtered by category / state. */
export function listCapabilities(registry: CapabilityRegistry, opts?: ListCapabilitiesOptions): Capability[] {
  let out = registry.capabilities;
  if (opts) {
    if (opts.category !== undefined) out = out.filter((c) => c.category === opts.category);
    if (opts.state !== undefined) out = out.filter((c) => c.state === opts.state);
    if (opts.onlyAvailableImplementation === true) out = out.filter((c) => c.installed);
  }
  return out;
}

/** Setup status grouped by state (for get_setup_status + progress indicator). */
export interface SetupStatus {
  operational: string[];
  configured: string[];
  installed: string[];
  suspended: string[];
  unavailable: string[];
  counts: Record<CapabilityState, number>;
  summary: string;
}

export function getSetupStatus(registry: CapabilityRegistry): SetupStatus {
  const groups: Record<CapabilityState, string[]> = {
    operational: [], configured: [], installed: [], suspended: [], unavailable: [],
  };
  for (const c of registry.capabilities) groups[c.state].push(c.id);
  const counts: Record<CapabilityState, number> = {
    operational: groups.operational.length,
    configured: groups.configured.length,
    installed: groups.installed.length,
    suspended: groups.suspended.length,
    unavailable: groups.unavailable.length,
  };
  const summary =
    counts.operational + " operative, " + counts.configured + " da completare, " +
    counts.installed + " da configurare, " + counts.suspended + " sospese, " +
    counts.unavailable + " non disponibili.";
  return {
    operational: groups.operational, configured: groups.configured,
    installed: groups.installed, suspended: groups.suspended,
    unavailable: groups.unavailable, counts, summary,
  };
}

/** Compact index for the model context (~500-token budget, REV-G-001-81 §5).
 *  Excludes not-available-implementation capabilities by default (noise
 *  reduction); the caller may request the full index. */
export function compactIndexForModel(
  registry: CapabilityRegistry,
  opts?: { includeUnavailable?: boolean },
): CompactCapability[] {
  if (opts && opts.includeUnavailable === true) return registry.compactIndex;
  return registry.compactIndex.filter((c) => c.state !== "unavailable");
}

// ============================================================================
// ALPHA-GOV-P1R-01 (P1-R02, SEAM, reversible): the perimeter-aware tool-state
// representation. When the ACTIVE perimeter renders a tool unconditionally
// not invokable (e.g. exec/process under an active workspace scope), the
// governed catalog EXCLUDES the definition from the turn and represents the
// state with the SAME CapabilityState vocabulary (the installed/configured/
// operational columns, §4) so the model knows the authorized alternatives
// BEFORE planning — not after a refusal. This is a PURE presentation
// record: it NEVER enforces anything (the dispatch-time perimeter is the
// enforcement point and is unchanged) and it NEVER fabricates a capability
// (installed/configured stay codebase facts; invokable is the runtime
// verdict of the perimeter). Seam ABSENT => nothing imports this.
// ============================================================================

export interface PerimeterToolState {
  name: string;
  /** Codebase fact: the implementation IS shipped (unchanged by the perimeter). */
  installed: true;
  /** Codebase fact: the tool IS configured (unchanged by the perimeter). */
  configured: true;
  /** Runtime verdict of the ACTIVE perimeter: the tool is NOT invokable. */
  invokable: false;
  /** The CapabilityState vocabulary value: explicitly suspended at runtime. */
  state: CapabilityState;
  /** User-facing reason (the perimeter's own refusal text — no secrets). */
  stateReason: string;
  /** The operations on THIS tool that remain authorized (empty: barred). */
  authorizedOperations: readonly string[];
  /** Argument-dependent limitations: "unconditional" when the bar is not
   *  argument-sensitive (the perimeter bars the tool regardless of args). */
  argumentDependentLimitations: string;
}

/** Build the coherent perimeter tool-state record for ONE excluded tool. */
export function describePerimeterToolState(name: string, reason: string): PerimeterToolState {
  return {
    name,
    installed: true,
    configured: true,
    invokable: false,
    state: "suspended",
    stateReason: String(reason ?? ""),
    authorizedOperations: [],
    argumentDependentLimitations: "unconditional: the active perimeter bars the tool regardless of arguments",
  };
}
