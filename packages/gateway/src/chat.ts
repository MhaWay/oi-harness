// Chat: conversational interface bound to a persistent session, with a bounded tool loop.
// History = session entries of kind 'chat' (user/assistant); memory injected as context.
// Tools: local exec/fs/memory + device-offered tools ("<deviceId>:<tool>", may prompt owner).
import { readdirSync, readFileSync, writeFileSync, rmSync, mkdirSync, statSync } from "node:fs";
import { ObsidianRuntime } from "./obsidian.ts";
import { voiceTts, voiceAsr, type VoiceConfig } from "./voice.ts";
import { basename } from "node:path";
import { chatOnce, chatOnceStream, type SettingsStore, type Effort } from "./models.ts";
import type { SessionsStore, MemoryStore } from "@o-harness/core";
import { validateCompleteRequest } from "./core/authoritative-context.ts";
import { describePerimeterToolState } from "./capability-registry.ts";
import { createDispatchGate, acquireAuthority } from "./core/authority.ts";
import { ExecutionAdapter, resolveShareFile, webFetch as fetchWeb, semanticsForTool } from "./core/execution-adapter.ts";
import type { ActionSemantics } from "./core/loop/types.ts";
import type { DeviceToolRef, MemoryToolOp, MemorySubjectResolution } from "./core/execution-adapter.ts";
import { requireFullDurableHook, stableHash, type DurableBoundaryHook } from "./core/durable-kernel.ts";
import type { Po11DispatchBoundaryInput } from "./presence-routing.ts";
import { resolveDispatchTarget } from "./core/transport.ts";
import { runLoop } from "./core/loop/loop.ts";
import { ActionOutcomeError, TransportError } from "./core/loop/types.ts";
import type { LoopContext, LoopHooks, LoopStepResult, Plan, PlanResult, ObserveVerdict, DecisionAction, ActionOutcome, ActionSemantics } from "./core/loop/types.ts";
import { createExecutionContext } from "./core/execution-context.ts";
import type { ExecutionContext, ElementaryOp } from "./core/execution-context.ts";
import { selectCapabilitiesGeneralized } from "./core/capability-selection-p14.ts";
import { classifyToolFailure, normalizeBlockedRecords, serializeBlockedRecords, gateChannelDispatch, canonicalOperationIdentity } from "./core/p14-runtime-seam.ts";
import { memoryScopeKey, evaluateChannelAction } from "./core/channel-authority-p14.ts";
import { decideGovernedMemoryVisibility } from "./core/memory-visibility.ts";
import type { P14BlockedRecord } from "./core/p14-runtime-seam.ts";

export interface ChatOptions {
  settings: SettingsStore;
  sessions: SessionsStore;
  memory: MemoryStore;
  /** ALPHA-GOV-ISO-01 / ISO-BC01..03 (SEAM, reversible): SESSION-SCOPED
   *  memory visibility for the conversation runtime. ABSENT (default) =>
   *  the recall + memory-tool baseline stands BYTE-IDENTICAL (the frozen
   *  guarantees on the unscoped legacy acquisition are preserved verbatim).
   *  PRESENT (=== true) => conversation-private facts are stored AND
   *  recalled under a per-session `visibility` scope (additive dimension,
   *  separate from the semantic `subject`), and historical records with
   *  INDETERMINATE visibility are excluded from automatic recall (ISO-BC04).
   *  Enabled ONLY by the production gateway (createDefaultGateway); the
   *  test rigs construct the runtime WITHOUT it, so their baseline is
   *  untouched. Resolved ONCE in the constructor (seam pattern). */
  memorySessionScoping?: boolean;
  /** ALPHA-GOV-P1R-01 (P1-R01, SEAM, reversible): authoritative effect
   *  classification of PROVABLE pre-execution refusals. ABSENT / not
   *  exactly true => the adapter's classifyOutcome baseline stands
   *  VERBATIM (byte-identical). EXACTLY true => the adapter converts a
   *  structured pre-execution refusal into a not_applied outcome at the
   *  dispatch boundary (NEVER inferred from error text). Resolved ONCE in
   *  the constructor (seam pattern). */
  authoritativeRefusalClassification?: boolean;
  /** ALPHA-GOV-P1R-01 (P1-R02, SEAM, reversible): the perimeter-aware tool
   *  catalog resolver. A HOST-SUPPLIED function consulted at catalog-build
   *  time: when the ACTIVE perimeter renders tools unconditionally not
   *  invokable (e.g. exec/process under an active workspace scope), those
   *  definitions are EXCLUDED from THIS turn's catalog and a coherent
   *  representation (installed/configured/invokable/authorized-operations/
   *  argument-dependent-limitations — the capability-registry vocabulary)
   *  is surfaced so the model knows the authorized alternatives BEFORE
   *  planning. The resolver is GUIDANCE ONLY: the dispatch-time perimeter
   *  still enforces EVERY dispatch (a model that emits an excluded tool is
   *  still refused at the boundary — R01 classifies the refusal, R03
   *  re-plans it). ABSENT / not a function => the FULL catalog stands
   *  byte-identical. Resolved ONCE in the constructor (seam pattern). */
  perimeterToolAvailability?: (input: { tools: readonly string[] }) =>
    | { unavailable: readonly string[]; reason: string; alternatives?: readonly string[] }
    | undefined;
  /** ALPHA-GOV-P1R-01 (P1-R04, SEAM, reversible): the DETERMINISTIC terminal
   *  response. ABSENT / not exactly true => the baseline terminal text
   *  stands byte-identical. EXACTLY true => the terminal response is derived
   *  from the ENTIRE effect sequence of the turn: the final error NEVER
   *  obscures previously completed+verified operations, and the five
   *  aspects (objective outcome / individual op outcomes / stop motivation /
   *  uncertain effects / result communicated to the user) are kept SEPARATE.
   *  Resolved ONCE in the constructor (seam pattern). */
  deterministicTerminalResponse?: boolean;
  /** P1-BC02: the OPTIONAL audit seam for the TERMINAL derivation — the
   *  TECHNICAL record (the five DISTINCT stages per operation: accepted /
   *  executed / effect observed / effect verified / objective satisfied,
   *  plus the stop motivation + the uncertain effects) stays SEPARATE
   *  from the ordinary surface. ABSENT => no audit hook (the baseline
   *  stands byte-identical). PRESENT (the production gateway under the
   *  R04 seam) => every DERIVED terminal response is audited
   *  (chat.terminal.derived). The record is derived from the AUTHORITATIVE
   *  LOOP-F01 outcomes ONLY — NEVER inferred from error text. */
  terminalDerivationAudit?: (ev: { sessionId: string; derivation: string; objectiveOutcome: string; stopMotivation: string; operations: unknown[]; uncertainEffects: string[] }) => void;
  /** B-002 ACTIVE WIRING (explicit opt-in, development-only): durable
   *  elementary-effect boundary (DurableKernel from core/durable-kernel.ts).
   *  ABSENT (default) => the runtime behaves EXACTLY as before (no journal,
   *  no persistence, unchanged semantics). PRESENT => every elementary
   *  dispatch inside the ExecutionAdapter crosses the durable boundary
   *  (budget pre-commit + write-ahead intent before, transport settlement
   *  after). The hook never decides execution and never verifies effects.
   *  B002-R01: in DMR the lifecycle is BINDING — requireFullDurableHook
   *  validates the supplied hook at chat() ENTRY (partial hooks throw), and
   *  openMission/commitPreActivityBudget failures terminate the run
   *  STRUCTURALLY before any activity. Construction of a DurableKernel
   *  REQUIRES developmentOnly:true. */
  durableHook?: DurableBoundaryHook;
  /** P12 EXPERIMENTAL (explicit opt-in, development-only, DISABLED BY
   *  DEFAULT): the isolated semantics seam the controlled variant replay
   *  uses. ABSENT (default) => the runtime resolves action semantics EXACTLY
   *  as before (the trusted production registry via semanticsForTool).
   *  PRESENT => for each tool the resolver's result is preferred when
   *  truthy; otherwise the production registry is used. This NEVER decides
   *  execution and NEVER verifies effects: the frozen governance contracts
   *  (the uncertain_effect retry matrix, dispatch gate, provenance,
   *  fail-closed) are UNCHANGED — they only ever see the resolved semantics.
   *  Reversible: removing the option restores production behaviour. */
  experimentalSemanticsResolver?: (tool: string) => ActionSemantics | undefined;
  /** P12 EXPERIMENTAL (explicit opt-in, development-only, DISABLED BY
   *  DEFAULT): the isolated context-compaction seam the controlled variant
   *  replay uses (V2/V3). ABSENT (default) => the provider receives EXACTLY
   *  the validated wire payload + the full catalog (no compaction — the
   *  production behaviour is unchanged). PRESENT => the compactor is applied
   *  to the payload SENT to the provider AFTER governance has validated the
   *  ACTUAL wire (revalidateOiPayload): the compacted representation is
   *  NEVER the governance input. The compactor NEVER decides execution and
   *  NEVER verifies effects — the frozen governance contracts are UNCHANGED.
   *  Reversible: removing the option restores production behaviour. */
  experimentalContextCompactor?: {
    compactHistory: (messages: any[]) => any[];
    compactCatalog: (tools: any[]) => any[];
  };
  /** P13 EXPERIMENTAL (explicit opt-in, development-only, DISABLED BY
   *  DEFAULT): the isolated capability-selection seam (Adaptive Context
   *  Selection). ABSENT (default) => the provider receives the FULL catalog
   *  unchanged (production behaviour). PRESENT => the selector is applied to
   *  the catalog SENT to the provider AFTER governance validated the ACTUAL
   *  wire: the selected representation is NEVER the governance input, NEVER
   *  decides execution and NEVER verifies effects — authority is still
   *  enforced by the runtime dispatch gate (AUTH-06). Selection is
   *  presentation-only and reversible: removing the option restores
   *  production behaviour. F02 visibility boundary: when the authority
   *  snapshot is NOT available the selector exposes ONLY the certainly-visible
   *  perimeter (device-offered tools) and FAILS CLOSED without it — never the
   *  full catalog; the wiring supplies the perimeter from the trusted
   *  device-tool source. */
  experimentalCapabilitySelector?: (
    input: import("./core/capability-selection.ts").CapabilitySelectionInput,
  ) => import("./core/capability-selection.ts").CapabilitySelectionResult;
  /** P14 EXPERIMENTAL (explicit opt-in, development-only, DISABLED BY
   *  DEFAULT): the integrated governed-availability + recovery + channel-
   *  authority seam (R01). ABSENT (default) => EVERY P14 code path is inert
   *  and the runtime behaviour is equivalent to the frozen baseline.
   *  PRESENT => the P14 primitives are applied at: catalog compilation
   *  (presentation-only generalized availability, R05 device states), the OI
   *  cognitive loop (ADDITIVE channel-authority gate R04 + recovery replay
   *  block R02 with sanitized observations), the trusted-semantics hook (the
   *  P14 OperationSemantics layer feeds the SAME hook the kernel matrix
   *  consults — AUTH-F04 unchanged), and durable blocked-dispatch records
   *  (B-003 reconciliation routing; survives restarts when persistence is
   *  wired). The seam NEVER relaxes authority: the AUTH-06 dispatch gate,
   *  the uncertain_effect guard and the frozen A–F contracts are UNCHANGED.
   *  Reversible: removing the option restores production behaviour. */
  experimentalP14?: {
    /** Availability (R05): generalized-selector inputs from TRUSTED wiring. */
    availability?: {
      deviceStatus?: Readonly<Record<string, import("./core/capability-selection-p14.ts").DeviceConnectionState>>;
      revokedGrants?: readonly string[];
      visibilityPerimeter?: readonly string[];
    };
    /** Recovery (R02): taxonomy integration on the OI failure path. */
    recovery?: {
      /** Trusted operation semantics per tool (registry/device metadata). */
      semanticsFor?: (tool: string) => import("./core/recovery-taxonomy-p14.ts").OperationSemantics | undefined;
      /** Authoritative effect evidence (durable record / B-003). */
      effectEvidenceFor?: (ref: string) => import("./core/recovery-taxonomy-p14.ts").EffectEvidence | undefined;
      /** R10 (BC08): the B-003 verification entry invoked when the recovery
       *  policy is `reconcile` (host-wired to the durable journal / kernel
       *  verification path). The invocation is OPERATIONAL: its outcome is
       *  appended to the sanitized observation the model receives. Absent =>
       *  the reconcile policy still blocks new mutations (unchanged) but no
       *  verification entry is available (uncertainty preserved). */
      reconcileHook?: (req: {
        ref: string;
        tool: string;
        operationKey: string;
        effectState: import("./core/recovery-taxonomy-p14.ts").EffectState;
        policy: import("./core/recovery-taxonomy-p14.ts").RecoveryPolicy;
      }) => { status: "verified" | "unresolved" | "unavailable"; detail?: string } | undefined;
      /** DURABLE persistence of blocked-dispatch records (restart survival). */
      persistence?: { load: () => unknown; save: (state: unknown) => void };
    };
    /** Channel authority (R04/R09): host-verified binding + policy + TRUSTED
     *  action contracts for this session. The contracts come from the
     *  capability registry (host-provided — NEVER from message content):
     *  `requiresRecipient` makes an absent recipient list an EXPLICIT
     *  refusal; a memory-class `actionClass` REQUIRES a declared namespace
     *  (fail-closed). `memoryNamespace` declares the session's durable
     *  memory namespace for the context-bound scope key. */
    channel?: {
      binding: import("./core/channel-authority-p14.ts").ChannelBinding;
      policy?: import("./core/channel-authority-p14.ts").ChannelPolicy;
      associations?: readonly import("./core/channel-authority-p14.ts").PrincipalAssociation[];
      actionContracts?: Readonly<Record<string, { requiresRecipient?: boolean; actionClass?: "communication" | "memory_read" | "memory_write" | "other"; memoryNamespace?: string }>>;
      memoryNamespace?: string;
      /** P15-A (REV-G-001-53): optional HOST AUDIT for the governed memory
       *  tool operations — diagnostic detail ONLY (never tool-result
       *  content; the no-oracle rule). TEST-ONLY seam wiring. */
      memoryToolAudit?: (event: { op: string; code: string; detail: string }) => void;
      /** R15 (REV-G-001-45): explicit MEMORY AUTHORITY gate evaluated BEFORE
       *  context compilation. PRESENT => the governed context memory read is
       *  admitted ONLY through evaluateChannelAction (fail-closed: an explicit
       *  denial => ZERO acquisition). ABSENT => the channel-scoped acquisition
       *  is UNCHANGED (R09 behaviour preserved). */
      memoryAuthority?: {
        readAction: string;
        /** P15-A (REV-G-001-53): the WRITE action gate for the governed
         *  memory TOOLS (memory_add / memory_update): the subject resolver
         *  evaluates evaluateChannelAction with actionClass "memory_write"
         *  and the SAME declared namespace. ABSENT => governed memory
         *  mutations FAIL CLOSED (structured refusal, ZERO mutation);
         *  governed memory_search keeps its read gate. TEST-ONLY seam. */
        writeAction?: string;
      };
    };
  };
  /** P0-1 (Phase 5): the 4th argument is the PER-INVOCATION ExecutionContext.
   *  Present = the OI path (the gateway rechecks the live authority on the
   *  ACTUAL target before a fallback). Absent = the explicit legacy/admin
   *  path (the gateway's own trusted authority governs). */
  callDevice: (deviceId: string, method: string, params?: unknown, ctx?: import("./core/execution-context.ts").ExecutionContext) => Promise<unknown>;
  /** Offered device tools (e.g. phone calendar). Map deviceId -> tools. May require per-call approval. */
  listDeviceTools?: () => Record<string, { name: string; description?: string; parameters?: Record<string, unknown> }[]>;
  callTool?: (deviceId: string, tool: string, args: unknown, requester: string, ctx?: import("./core/execution-context.ts").ExecutionContext) => Promise<unknown>;
  /** EXEC-F03 (Phase 5C): principal-specific local-op policy. The gateway wires
   *  this from the EXISTING authenticated roles/scopes so two principals do NOT
   *  receive identical privileges. Absent -> the conservative default
   *  (LOCAL_LOCAL_OPS). */
  /** BC03 (REV-G-001-97 §2): OPTIONAL audit seam — every local tool dispatch
   *  decision (allowed/denied) is reported here for independent reconciliation.
   *  ABSENT => baseline unchanged (seam pattern).
   *  REV-G-001-107 P1: ADDITIVE optional `sessionId` — every ChatRuntime
   *  emission site has the session id IN SCOPE and fills it, so a consumer
   *  can attribute the decision PER SESSION without heuristics. The
   *  execution-adapter's own dispatchAudit emissions (core/execution-
   *  adapter.ts) carry NO sessionId (its ExecutionContext does not carry
   *  one): those events remain attributable ONLY through the consumer's
   *  conservative fallback. The field is OPTIONAL and observational — it
   *  never changes a dispatch decision. */
  toolDispatchAudit?: (ev: { tool: string; device: string; op: string; decision: "allowed" | "denied"; reason?: string; sessionId?: string }) => void;

  localOpsForPrincipal?: (principalId: string) => readonly string[];
  /** EXEC-F03 (Phase 5D): the principal's local-operation CEILING. When wired,
   *  the dispatch gate refuses ANY local op outside the ceiling, so a grants
   *  entry can never ELEVATE a principal above its role/scope policy (a global
   *  grant for exec cannot authorize a read-only principal). The ceiling is
   *  re-evaluated LIVE at dispatch time from the principal's CURRENT scopes. */
  localOpCeilingForPrincipal?: (principalId: string) => readonly string[];
  /** P0-3 (Phase 5E): the principal's REMOTE-operation ceiling. The dispatch
   *  gate refuses ANY remote capability outside the ceiling, so a grants entry
   *  can never elevate a principal above its role/scope policy on the remote
   *  path. A principal with an EMPTY/UNKNOWN scope set gets NO remote capability
   *  (deny). Absent -> grants-store-only behaviour (explicit legacy callers). */
  remoteCeilingForPrincipal?: (principalId: string) => readonly string[];
  broadcast?: (topic: string, data: unknown) => void;
  maxTurns?: number;
  /** Connected devices (live): environment map + per-device tool defs. */
  devices?: () => { id: string; name: string; kind: string; status?: string; capabilities?: string[]; meta?: Record<string, unknown> }[];
  host?: () => { platform: string; arch: string; hostname: string };
  /** Persona for this chat: core = Ordis (main assistant), dot = dots-style worker. */
  persona?: "core" | "dot";
  /** OI A-004: context mode selector (S01). Default "legacy" = original behavior.
   *  "shadow" = parallel OI compile, diagnostic only, legacy authoritative.
   *  "oi" = OI authoritative (A-004 test environment only; fail-closed). */
  contextMode?: import("./core/shadow.ts").ContextMode;
  /** Steering: inject a message into a live loop (immediate). */
  steer?: (sessionId: string, message: string) => boolean;
  /** Queue a message to be injected after the current run finishes. */
  queue?: (sessionId: string, message: string) => boolean;
  /** Interrupt a running loop (take over). */
  interrupt?: (sessionId: string) => void;
  /** Send a direct notification to the user (native phone + GUI toast). */
  notify?: (title: string, body: string, deviceId?: string) => Promise<boolean>;
  /** Projects (work units): list + reverse lookup for the environment block. */
  projects?: () => Array<{ id: string; name: string; notes: string; sessions: string[] }>;
  projectOf?: (sessionId: string) => { id: string; name: string; notes: string } | undefined;
  /** Update a project's notes (used by the project_note tool). */
  projectSetNotes?: (id: string, notes: string) => { id: string; name: string; notes: string } | null;
  /** Connections (model-configured integrations): list + upsert + remove. */
  connections?: () => Array<{ id: string; kind: string; name: string; status: string; details: string; config: Record<string, string>; updatedAt: number; createdBy: string }>;
  connectionUpsert?: (p: { kind?: string; name?: string; status?: string; details?: string; config?: Record<string, string>; id?: string }) => { id: string; kind: string; name: string; status: string; details: string; updatedAt: number } | null;
  connectionRemove?: (id: string) => boolean;
  /** TTS/ASR via the configured voice services (dedicated audio tools). */
  voiceTts?: (text: string, voice?: string) => Promise<Uint8Array>;
  voiceAsr?: (audioB64: string, language?: string) => Promise<string>;
  voiceCfg?: () => VoiceConfig;
  /** Obsidian vault runtime (markdown notes memory). */
  /** Skills vault (task procedures as markdown files). */
  skills?: { list(): { name: string; description: string }[]; read(name: string): string | null; write(name: string, content: string): { ok: boolean; name: string }; remove(name: string): boolean };
  obsidian?: ObsidianRuntime;
  /** OI A-004 step 02: Grants store for authority integration (AUTH-01..08). */
  grants?: import("@o-harness/core").GrantsStore;
  /**
   * OI A-004 F01 (ACTIVE-F01): accounting adapter for the OI authoritative path.
   * If provided, its accuracy determines the accounting accuracy (injected by
   * tests or verified deployments). If omitted, the default deployed adapter is
   * used (model-family char-ratio estimator, honest accuracy "estimated").
   */
  accountingAdapter?: import("./core/token-accounting.ts").AccountingAdapter;
  /**
   * REV-A-005-PROVIDER-ACCOUNTING-02 (AUTHORIZED): factory for the
   * provider tokenizer bound to the ACTUAL resolved deployment of each request
   * (identity = providerId + baseUrl + servedModelId). When wired, EVERY OI
   * inference is preceded by an authoritative /tokenize validation of the
   * SAME final wire payload that the provider adapter sends (payload identity:
   * one representation, one count). Return undefined when the deployment has
   * no provider-tokenizer capability — the sync accounting revalidation still
   * gates, with an explicit diagnostic broadcast.
   */
  providerTokenizerFactory?: (info: { providerId: string; baseUrl: string; modelId: string }) => import("./core/provider-tokenizer.ts").ProviderTokenizer | undefined;
  /** B002-R01 (REV-B-002-04): the ACTUAL name of the cognitive activity whose
   *  budget is pre-committed BEFORE the first activity (default
   *  "chat.run.pre-activity"). Persisted verbatim in budget_committed.activity
   *  so a restart can distinguish the REAL pre-activity commit. */
  durableActivity?: string;
  /** D-W03 (pre-build arbitration): the GATED Ordis supervision surface
   *  for the cognitive-path tools (ordis_status / ordis_list /
   *  ordis_getreference / ordis_supervise / ordis_delegate). A LAZY
   *  resolver: the gateway wires it at ChatRuntime construction (this.ordis
   *  is constructed LATER in the gateway constructor) and it resolves to
   *  null whenever the D-001 opt-in is OFF — the five tool defs are then
   *  NEVER offered and the legacy baseline stays BIT-IDENTICAL. The surface
   *  is PRESENT ONLY behind the opt-in. Principals are HOST-DERIVED by the
   *  chat invocation (AUTH-F02) and passed into every surface call; the
   *  delegate seam forwards ONLY {task, idempotencyKey} into the REAL
   *  governed admission — the handler NEVER fabricates an objective or an
   *  accounting binding: the runtime binds the operational objective
   *  HOST-SIDE inside OrdisIntegration through the EXISTING
   *  ObjectiveRuntime (D-W01-R) — the model NEVER confers budget or
   *  authority. */
  ordisSupervision?: () => OrdisSupervisionSurface | null;
  /** D-W04-R (SESSION_AND_CONTEXT_ISOLATION): the conservative governed-
   *  session recognition hook for the in-chat session surfaces (dot_list /
   *  dot_send / dot_status / dot_kill). Returns the refusal reason for a
   *  governed (or unrecognizable — fail-closed) session id, null when the
   *  id is NOT governed. ABSENT => ZERO behaviour change (the existing
   *  non-gateway rigs keep the legacy semantics verbatim). */
  governedSessionRefusal?: (sessionId: string) => string | null;
}

/** D-W03 (pre-build arbitration): the gated supervision callback
 *  surface the gateway wires from OrdisIntegration BEHIND the D-001 opt-in.
 *  GOVERNANCE CONSTRAINT (verbatim intent): "The model proposes the
 *  task; the runtime determines principal, binding, objective, authority
 *  ceiling, deadline and reservation. NONE of these may be implicitly
 *  conferred by the model." The surface therefore takes the HOST-DERIVED
 *  principal as an explicit argument and carries NO model-supplied
 *  governance fields:
 *    - status / list / reference / supervise: EXCLUSIVELY supervision
 *      (read-only, deterministic, PROVIDER-INDEPENDENT — they never wait
 *      on an inference slot and are never gated by provider capacity);
 *    - delegate: Ordis's REAL cognitive path through the SAME governed
 *      admission (OrdisIntegration.delegate) — the handler derives the
 *      idempotencyKey; authority ceiling / agent binding / deadline are
 *      derived INSIDE the integration (never here). */
export interface OrdisSupervisionSurface {
  /** OrdisIntegration.getStatus(handle, principalId) — scoped read. */
  status(handle: string, principalId: string): unknown;
  /** OrdisIntegration.listMissions(principalId) — scoped read. */
  list(principalId: string): unknown;
  /** OrdisIntegration.getReference(handle, principalId) — scoped read. */
  reference(handle: string, principalId: string): unknown;
  /** OrdisIntegration.supervise(subject, principalId) — scoped read. */
  supervise(subject: { kind: string; id: string }, principalId: string): unknown;
  /** OrdisIntegration.delegate(principalId, {task, idempotencyKey},
   *  constraint?) — the REAL governed admission. The surface signature
   *  structurally EXCLUDES objectiveId / accountingBinding / deadlineAt /
   *  agentId: an objective-bound delegation is NOT fabricated from this
   *  seam. D-W03-R (P0): the OPTIONAL third argument is the HOST-DERIVED
   *  calling-mission authority constraint — the new admission's ceiling
   *  SHRINKS to its intersection with the calling mission's conserved
   *  ceiling (shrink-only). It is NEVER model-supplied: the chat handler
   *  derives it ONLY from the durable proof below. */
  delegate(principalId: string, req: { task: string; idempotencyKey: string }, constraint?: { callingMissionCeiling: readonly string[] }): Promise<{ ok: true; reference: unknown; agentId: string } | { ok: false; code: string; reason: string }>;
  /** D-W03-R (P0): PROVE the calling mission's bounded authority for a
   *  MUTATIVE re-delegation dispatched from INSIDE a governed mission
   *  (a Minion re-delegating). OPTIONAL on the surface shape (a test
   *  stub may omit it); the chat handler REFUSES fail-closed whenever a
   *  bound mission is present and the proof seam is absent or refuses.
   *  The proof is the DURABLE admission record of the bound mission
   *  (existence + live in-flight state + NON-EMPTY conserved ceiling) —
   *  NEVER a caller-supplied string. */
  proveCallingMissionAuthority?(missionId: string): { ok: true; value: { missionId: string; principalId: string; admissionId: string; authorityCeiling: readonly string[] } } | { ok: false; code: string; reason: string };
}

/** Persona prompts selected by session kind (core = Ordis, dot = dots-style worker). */
// Persona prompts removed per user request.

const CHAT_SYSTEM = "You are O-Harness, a personal assistant running on the user's own hardware (gateway + devices + minions). " +
  "You can act: use tools to check things (exec, read_file, write_file), consult memory (memory_search), save durable facts (memory_add), " +
  "or call device tools named <deviceId>:<tool> (the device owner may be asked to approve). Prefer action over speculation; when something " +
  "durable is learned or decided, offer to remember it (or use memory_add for clear facts). Answer concisely. When you mention, create, record or produce a file the user should be able to hear, view or download (recordings, audio, reports, media, documents), call share_file with its path so the chat renders it as a playable/viewable card; files you write via write_file are exposed automatically.";

/** AUTH-F01 (Phase 5): a tool is REMOTE (device-targeted, subject to the grants
 *  store) iff its name carries a device prefix "<deviceId>:<tool>". Local gateway
 *  tools (exec, read_file, write_file, memory_*, ...) have no prefix and run
 *  under the gateway's own authority — but still pass the dispatch gate, whose
 *  explicit local-op policy (below) decides which local operations are permitted
 *  to the principal. */
function isRemoteTool(name: string): boolean {
  return name.includes(":");
}

/** AUTH-F01 (Phase 5): the EXPLICIT policy of which LOCAL operations the OI
 *  dispatch gate permits a principal to run. Conservative-in-doubt: only
 *  genuinely read-only local tools are auto-permitted. Mutating local operations
 *  (exec, write_file, edit_file, memory_add/update, obsidian_write, project_note,
 *  connection_*, share_file, ...) are NOT listed -> denied unless a grant or a
 *  broader policy explicitly permits them. This is the policy required
 *  ("a policy must explicitly state which local ops are permitted to the
 *  principal"); it is NOT "any local op is allowed". */
/** LOOP-F07 (Phase 5): the limited budget for rejecting a multi-tool-call batch
 *  under the one-action-per-decision contract. After this many rejections the
 *  loop halts with an explicit reason instead of looping forever. */
const MULTI_TOOL_BUDGET = 3;

// EXEC-F02 (Phase 5C) capability identity: the tool NAME (preflight) and the
// elementary METHOD (dispatch) must resolve to the SAME canonical authorization.
// read_file and fs.read are the same capability; write_file and fs.write are
// the same capability. Canonicalising at the single chokepoint (the execution
// context authorize wrapper + the act() preflight) means preflight and the
// binding per-effect check agree on the identifier.
function canonicalLocalOp(tool: string): string {
  switch (tool) {
    case "fs.read": return "read_file";
    case "fs.write": return "write_file";
    default: return tool;
  }
}

// EXEC-F03 (Phase 5C): role-based LOCAL-op policies reusing the EXISTING
// authenticated roles/scopes (admin token -> "admin"; paired device -> its
// deviceId + pairing scopes read/write/admin). NO new IAM or grants schema.
// Conservative: read scope -> read-only local ops; write scope -> + fs writes;
// admin -> + exec and the remaining mutating local ops.
export const READ_LOCAL_OPS: readonly string[] = [
  "read_file", "memory_search", "web_fetch", "skill_list", "skill_load",
  "obsidian_list", "obsidian_read", "obsidian_search", "connection_list",
  "project_list", "dot_list", "dot_status", "asr_transcribe",
];
export const WRITE_LOCAL_OPS: readonly string[] = [...READ_LOCAL_OPS, "write_file", "edit_file"];
export const ADMIN_LOCAL_OPS: readonly string[] = [...WRITE_LOCAL_OPS, "exec", "memory_add", "memory_update", "process", "connection_upsert", "connection_remove", "project_note"];

export const LOCAL_LOCAL_OPS: readonly string[] = [
  "read_file",
  "memory_search",
  "web_fetch",
  "skill_list",
  "skill_load",
  "obsidian_list",
  "obsidian_read",
  "obsidian_search",
  "connection_list",
  "project_list",
  "dot_list",
  "dot_status",
  "asr_transcribe",
];

/**
 * P15-A (REV-G-001-53): GOVERNED MEMORY TOOL AUTHORITY — resolve the memory
 * subject for ONE memory tool operation EXCLUSIVELY from HOST-VERIFIED
 * channel authority (never from model-supplied args). TEST-ONLY seam
 * wiring: the production gateway sets NO experimentalP14/experimentalP15
 * (verified — grep gateway.ts), so this resolver is inert in production; it
 * is the additive, reversible seam of the R15/R23 pattern.
 *
 * Returns UNDEFINED ("not applicable") when governedContext !== true or the
 * channel seam is ABSENT => the ExecutionAdapter baseline stands VERBATIM
 * (byte-identical production behaviour). Otherwise a MemorySubjectResolution:
 *  - { subject } — admitted: the context-bound scope key
 *    memoryScopeKey(binding, namespace) via the FROZEN channel-authority
 *    primitives (principal + channel + account + conversation +
 *    private/group + namespace).
 *  - { denial } — fail-closed: the action gate or the declared namespace is
 *    ABSENT, or the policy denies the memory_read/memory_write class
 *    (revocation between turns is honoured: the seam is read LIVE at every
 *    invocation) => ZERO acquisition (search) / structured refusal
 *    (add/update).
 * PURE + deterministic; reuses channel-authority-p14.ts UNCHANGED.
 */
export function resolveGovernedMemoryToolSubject(
  channel:
    | {
        readonly binding: import("./core/channel-authority-p14.ts").ChannelBinding;
        readonly policy?: import("./core/channel-authority-p14.ts").ChannelPolicy;
        readonly associations?: readonly import("./core/channel-authority-p14.ts").PrincipalAssociation[];
        readonly memoryNamespace?: string;
        readonly memoryAuthority?: { readonly readAction: string; readonly writeAction?: string };
      }
    | undefined,
  op: MemoryToolOp,
  governedContext: boolean,
): MemorySubjectResolution | undefined {
  // Not governed / seam ABSENT => "not applicable" => the baseline VERBATIM.
  if (governedContext !== true) return undefined;
  if (!channel) return undefined;
  const isWrite = op !== "search";
  const gate = channel.memoryAuthority;
  const action = isWrite ? gate?.writeAction : gate?.readAction;
  const ns = channel.memoryNamespace;
  if (typeof action !== "string" || action.trim().length === 0
      || typeof ns !== "string" || ns.trim().length === 0) {
    // Fail-closed (R20 discipline): the action gate or the declared
    // namespace is ABSENT => EXPLICIT denial — never an unscoped fallback.
    return {
      denial: {
        code: "memory_authority_gate_absent",
        reason: "P15-A: no " + (isWrite ? "write" : "read") + " action gate or no declared memory namespace => explicit refusal (fail-closed; ZERO acquisition / ZERO mutation)",
      },
    };
  }
  const decision = evaluateChannelAction(
    {
      binding: channel.binding,
      action,
      actionContract: { actionClass: isWrite ? "memory_write" : "memory_read" },
      memoryNamespace: ns,
    },
    channel.policy,
    channel.associations ?? [],
  );
  if (!decision.admitted) {
    return { denial: { code: String(decision.denial ?? "action_not_allowed"), reason: decision.reason } };
  }
  return { subject: decision.memoryScopeKey ?? memoryScopeKey(channel.binding, ns) };
}

/**
 * P16-B (REV-G-001-55): the GOVERNED-MEMORY subject resolution of ONE
 * memory tool invocation of a governed delegation launch (PURE; exported
 * for the witness). A governed invocation that CARRIES the host-derived
 * delegated memory subject (the secure-delegation seam conserved it at
 * admission and the governed launch carries it by value) IMPOSES it: the
 * delegated agent's memory authority is CONVERSATION-SCOPED (NEVER the
 * whole store; the model-supplied args.subject is overridden downstream).
 * ABSENT carried subject (the pre-P16-B baseline / an unscoped
 * delegation) => undefined ("not applicable") => the P15-A channel-seam
 * resolution stands VERBATIM (byte-identical). An INVALID carried subject
 * => explicit denial (fail closed; ZERO acquisition / ZERO mutation).
 * governedContext !== true => undefined (not applicable).
 */
export function resolveDelegatedMemorySubject(
  governedContext: boolean,
  carriedSubject: unknown,
): MemorySubjectResolution | undefined {
  if (governedContext !== true) return undefined;
  if (carriedSubject === undefined) return undefined;
  if (typeof carriedSubject !== "string" || carriedSubject.length === 0) {
    return {
      denial: {
        code: "p16b_delegated_memory_subject_invalid",
        reason: "P16-B: the carried governed-memory subject is invalid — explicit refusal (fail closed; ZERO acquisition / ZERO mutation; NEVER an unscoped fallback)",
      },
    };
  }
  return { subject: carriedSubject };
}

// context window management: keep this many recent chat entries verbatim; fold older into a rolling summary
// once more than SUMMARIZE_AT entries sit above the last summary.
const KEEP_VERBATIM = 12;
const SUMMARIZE_AT = 20;

const LOCAL_TOOLS = [
  {
    name: "exec",
    description: "Run a shell command on the user's machine (local). Returns {code, stdout, stderr}.",
    parameters: { type: "object", properties: { command: { type: "string" }, cwd: { type: "string" } }, required: ["command"] },
  },
  {
    name: "read_file",
    description: "Read a UTF-8 file from the local machine.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "write_file",
    description: "Write a UTF-8 file on the local machine (creates parent dirs). Use sparingly; ask before destructive writes.",
    parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
  },
  {
    name: "memory_search",
    description: "Search durable memory for relevant facts. Returns list with id/subject/text/score.",
    parameters: { type: "object", properties: { query: { type: "string" }, subject: { type: "string" }, limit: { type: "number" } }, required: ["query"] },
  },
  {
    name: "memory_add",
    description: "Remember a durable fact about the user or project. Use only for clear, stable facts (preferences, decisions, configs).",
    parameters: { type: "object", properties: { text: { type: "string" }, subject: { type: "string" } }, required: ["text"] },
  },
  {
    name: "edit_file",
    description: "Replace an exact string in a file on the gateway host (read+write atomically). Fails if old is missing or appears more than once unless all=true. Args: {path, old, new, all?}",
    parameters: { type: "object", properties: { path: { type: "string" }, old: { type: "string" }, new: { type: "string" }, all: { type: "boolean" } }, required: ["path", "old", "new"] },
  },
  {
    name: "process",
    description: "Background command lifecycle on the gateway host. op=start {command, cwd?} returns {pid, log}; op=status {pid} returns {running, code, tail}; op=kill {pid}; op=list {} lists pids. Prefer this over exec for anything longer than a few seconds.",
    parameters: { type: "object", properties: { op: { type: "string", enum: ["start", "status", "kill", "list"] }, command: { type: "string" }, cwd: { type: "string" }, pid: { type: "number" } }, required: ["op"] },
  },
  {
    name: "memory_update",
    description: "Correct or replace durable memory: adds a new memory and supersedes the one with the given id. Find ids with memory_search first. Args: {text, subject?, id?}",
    parameters: { type: "object", properties: { text: { type: "string" }, subject: { type: "string" }, id: { type: "string" } }, required: ["text"] },
  },
  {
    name: "dot_list",
    description: "List dedicated dot sessions (kind=dot) with their status and last message. Use to administer your dots.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "dot_create",
    description: "Create a dedicated dot session for a task (dots-style worker). Args: {title, task}. The dot gets its own session, persona and tool loop; message it via dot_message.",
    parameters: { type: "object", properties: { title: { type: "string" }, task: { type: "string" } }, required: ["task"] },
  },
  {
    name: "dot_send",
    description: "Send a message to another session (Ordis core or a dot worker) with steering. mode=steer (default) injects into a live loop so the target sees it immediately; mode=queue delivers when the target finishes its current turn; mode=take_over interrupts the target and hands the task to this message (use when the target is on the wrong track). Args: {sessionId, message, mode?}.",
    parameters: { type: "object", properties: { sessionId: { type: "string" }, message: { type: "string" }, mode: { type: "string", enum: ["steer", "queue", "take_over"] } }, required: ["sessionId", "message"] },
  },
{
    name: "notify_user",
    description: "Send a DIRECT notification to the user (native notification on their phone/companion app + GUI toast, or desktop GUI). Use when the user must be pulled into a decision, when a long task finishes, or to report progress they asked to hear about. Args: {title, body, device?}.",
    parameters: { type: "object", properties: { title: { type: "string" }, body: { type: "string" }, device: { type: "string" } }, required: ["title", "body"] },
  },
  {
    name: "dot_status",
    description: "Read a dot session: recent entries (last N) and status. Args: {sessionId, limit?}.",
    parameters: { type: "object", properties: { sessionId: { type: "string" }, limit: { type: "number" } }, required: ["sessionId"] },
  },
  {
    name: "dot_kill",
    description: "Archive (retire) a dot session. Args: {sessionId}.",
    parameters: { type: "object", properties: { sessionId: { type: "string" } }, required: ["sessionId"] },
  },
  {
    name: "project_list",
    description: "List projects (work units grouping sessions, notes and dot watches). Use to answer what projects exist, which sessions belong to one, and to resume context. Args: {}.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "project_note",
    description: "Append a durable note to a project's notes (use when you learn something the project should remember: decisions, gotchas, state). Args: {id, text}.",
    parameters: { type: "object", properties: { id: { type: "string" }, text: { type: "string" } }, required: ["id", "text"] },
  },
  {
    name: "share_file",
    description: "Expose a file in the chat: the GUI renders it as a card - audio playable inline, text/code/images viewable, everything downloadable. Use whenever you mention, create, record or produce a file the user should hear, see or download (recordings, reports, media, documents). write_file results are auto-exposed. Args: {path, title?}.",
    parameters: { type: "object", properties: { path: { type: "string" }, title: { type: "string" } }, required: ["path"] },
  },
  {
    name: "connection_list",
    description: "List the connections (integrations with external services: github, calendar, email, ...) currently configured for this harness. Secrets are masked. Use to answer what the harness is connected to and to manage existing connections. Args: {}.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "connection_set",
    description: "Create or update a connection (integration) between the harness and an external service. YOU configure it from what the user tells you (tokens, URLs, account names) - the user never hand-edits config. kind: github|calendar|email|home-assistant|other. status: configured|error|disabled. config: key-value pairs incl. tokens/secrets (stored locally, masked in the GUI). details: one-line human summary of what it is for. Args: {kind, name, status?, details?, config?, id? (id of an existing connection to update)}.",
    parameters: { type: "object", properties: { kind: { type: "string" }, name: { type: "string" }, status: { type: "string", enum: ["configured", "error", "disabled"] }, details: { type: "string" }, config: { type: "object" }, id: { type: "string" } }, required: ["kind", "name"] },
  },
  {
    name: "tts_speak",
    description: "Generate audio from text using the configured TTS service. Returns {path, size, url} - the file is auto-exposed as a playable card in chat. Use for: reading notes aloud, voice messages, accessibility, or any spoken output. Args: {text, voice? (optional voice id override)}",
    parameters: { type: "object", properties: { text: { type: "string" }, voice: { type: "string" } }, required: ["text"] },
  },
  {
    name: "asr_transcribe",
    description: "Transcribe audio to text using the configured ASR service. Provide base64-encoded audio. Returns {text}. Use for: voice notes from the user, meeting recordings, dictation. Args: {audio_b64, language?}",
    parameters: { type: "object", properties: { audio_b64: { type: "string" }, language: { type: "string" } }, required: ["audio_b64"] },
  },
  {
    name: "skill_list",
    description: "List reusable task procedures (skills) stored as markdown in the skills vault. Each entry has a name and a one-line description. Call skill_load before executing a procedure.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "skill_load",
    description: "Load the full markdown procedure of a skill (from skill_list). Read it carefully, then follow it with your tools. Args: {name}.",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "web_fetch",
    description: "Fetch a public http(s) URL and return {status, contentType, size, body} (body truncated to 20000 chars). Use for docs, repos, APIs, anything on the web. Private/loopback addresses are blocked. Args: {url}.",
    parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  },
  {
    name: "obsidian_list",
    description: "List markdown notes in the Obsidian vault. Returns notes sorted by modification time. Use to discover what the user has written, find related notes, or check vault structure. Args: {prefix? (filter by folder), limit?}",
    parameters: { type: "object", properties: { prefix: { type: "string" }, limit: { type: "number" } }, required: [] },
  },
  {
    name: "obsidian_read",
    description: "Read a note from the Obsidian vault. Returns the markdown content. Use to consult the user knowledge base before answering. Args: {name (note path relative to vault)}",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "obsidian_write",
    description: "Write or append to a note in the Obsidian vault. Use to save durable knowledge, meeting notes, decisions, or anything the user wants recorded in their vault. Args: {name, content, append? (default false = overwrite)}",
    parameters: { type: "object", properties: { name: { type: "string" }, content: { type: "string" }, append: { type: "boolean" } }, required: ["name", "content"] },
  },
  {
    name: "obsidian_search",
    description: "Search across all markdown notes in the Obsidian vault. Returns matching lines with note names and line numbers. Use to find relevant context before answering or to locate specific information. Args: {query, limit?}",
    parameters: { type: "object", properties: { query: { type: "string" }, limit: { type: "number" } }, required: ["query"] },
  },
  {
    name: "connection_remove",
    description: "Remove a connection by id. Args: {id}.",
    parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  }];

// ============================================================================
// D-W03 (pre-build arbitration): the Ordis cognitive-path tools —
// FOUR SUPERVISION tools (EXCLUSIVELY supervision: read-only, deterministic,
// PROVIDER-INDEPENDENT — they NEVER wait on an inference slot and are NEVER
// gated by provider capacity, Ruling 2) + ordis_delegate (delegation
// from Ordis's REAL cognitive path through the SAME governed admission,
// OrdisIntegration.delegate). GOVERNANCE CONSTRAINT: "The model proposes
// the task; the runtime determines principal, binding, objective, authority
// ceiling, deadline and reservation. NONE of these may be implicitly
// conferred by the model." => ordis_delegate's model-facing parameters are
// ONLY {task} (+ an optional idempotencyHint string) — the defs NEVER
// expose principal/binding/objective/ceiling/deadline/reservation/
// accountingBinding, and the handler IGNORES any governance-shaped field
// if the model emits one anyway. The defs are APPENDED by #buildRegistry()
// ONLY when the gated supervision surface RESOLVES (D-001 opt-in ON) —
// opt-OFF => the tools are NOT offered (bit-identical baseline).
// ============================================================================
const ORDIS_TOOL_NAMES: ReadonlySet<string> = new Set(["ordis_status", "ordis_list", "ordis_getreference", "ordis_supervise", "ordis_delegate"]);
function isOrdisToolName(name: string): boolean { return ORDIS_TOOL_NAMES.has(name); }

const ORDIS_SUPERVISION_TOOLS = [
  {
    name: "ordis_status",
    description: "Read the status of a delegated Ordis mission by its durable handle (the mission reference id returned by ordis_delegate). SUPERVISION-ONLY: a deterministic scoped read of durable state — it never consumes an inference slot and is never gated by provider capacity. The principal is HOST-DERIVED: you cannot confer or change it.",
    parameters: { type: "object", properties: { handle: { type: "string", description: "The mission handle (durable reference id)." } }, required: ["handle"], additionalProperties: false },
  },
  {
    name: "ordis_list",
    description: "List the Ordis missions delegated by the HOST-DERIVED principal (scoped read; deterministic; provider-independent — no inference slot, no provider-capacity gate).",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "ordis_getreference",
    description: "Fetch the durable MissionReference of a delegated Ordis mission by handle (scoped read; deterministic; provider-independent). The principal is HOST-DERIVED.",
    parameters: { type: "object", properties: { handle: { type: "string", description: "The mission handle (durable reference id)." } }, required: ["handle"], additionalProperties: false },
  },
  {
    name: "ordis_supervise",
    description: "Supervise an Ordis subject: the authoritative scoped read of its durable state (agent | mission | objective). Read-only, deterministic, provider-independent. The principal is HOST-DERIVED and ownership fails closed.",
    parameters: { type: "object", properties: { kind: { type: "string", enum: ["agent", "mission", "objective"] }, id: { type: "string", description: "The subject id (agent id / mission id / objective id)." } }, required: ["kind", "id"], additionalProperties: false },
  },
  {
    name: "ordis_delegate",
    description: "Delegate a task to an Ordis minion through the REAL governed admission (OrdisIntegration.delegate). The runtime derives the principal, the idempotency key, the authority ceiling, the agent binding, the deadline and the reservation — you propose the TASK ONLY and can NEVER confer governance fields (a principal/objective/ceiling/deadline/reservation/binding in your args is ignored). Returns the durable mission reference BEFORE completion.",
    parameters: { type: "object", properties: { task: { type: "string", description: "The task to delegate — the ONLY input you supply." }, idempotencyHint: { type: "string", description: "Optional hint distinguishing genuinely distinct delegations of similar tasks (hashed into the runtime-derived idempotency key; never used verbatim). NOT a governance field: it cannot confer identity, authority or funding." } }, required: ["task"], additionalProperties: false },
  },
];

export interface ChatToolStep { tool: string; args: unknown; result: string;
  /** ALPHA-GOV-P1R-01 (P1-R04, SEAM, reversible): the AUTHORITATIVE outcome
   *  status of this step's dispatch (the LOOP-F01 structured outcome — the
   *  authoritative point; NEVER inferred from error text). ABSENT when the
   *  seam is OFF (the step is byte-identical to the baseline). */
  outcomeStatus?: "success" | "failure";
  /** ALPHA-GOV-P1R-01 (P1-R04, SEAM): the AUTHORITATIVE effect state of a
   *  FAILURE ("not_applied" = verified no effect; "applied" = verified
   *  mutation; "unknown" = the effect CANNOT be ruled out). ABSENT when the
   *  seam is OFF or the step succeeded. */
  effectState?: "applied" | "not_applied" | "unknown"; }

export class ChatRuntime {
  /** Resolve a file path to a shareable descriptor (kind/mime/size/url) or null when missing. */
  #shareFile(path: string, title?: string): { file: { path: string; name: string; kind: string; mime: string; size: number; url: string; title?: string } } | null {
    try {
      const st = statSync(path);
      if (!st.isFile()) return null;
      const name = basename(path);
      const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
      const AUDIO = new Set(["wav", "mp3", "m4a", "ogg", "flac", "aac", "opus"]);
      const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);
      const TEXT = new Set(["txt", "md", "json", "csv", "log", "js", "ts", "py", "yaml", "yml", "html", "css", "xml"]);
      const kind = AUDIO.has(ext) ? "audio" : IMAGE.has(ext) ? "image" : TEXT.has(ext) ? "text" : "file";
      const mime = kind === "audio" ? (ext === "wav" ? "audio/wav" : "audio/mpeg") : kind === "image" ? (ext === "png" ? "image/png" : "image/jpeg") : "application/octet-stream";
      return { file: { path, name, kind, mime, size: st.size, url: "/file?path=" + encodeURIComponent(path), ...(title ? { title } : {}) } };
    } catch { return null; }
  }

  #opts: ChatOptions;
  /** ALPHA-GOV-ISO-01: the session-scoped memory-visibility gate, resolved
   *  ONCE here (seam pattern: a present option is captured at construction;
   *  ABSENT => false => the byte-identical baseline stands). */
  #memSessionScoping: boolean;
  /** ALPHA-GOV-P1R-01 (P1-R01): the authoritative-refusal seam gate,
   *  resolved ONCE here (seam pattern: ABSENT => false => the byte-identical
   *  baseline stands). Only the EXACT value true enables the gate. */
  #authorRefusalClass: boolean;
  /** ALPHA-GOV-P1R-01 (P1-R02, SEAM): the perimeter-aware catalog resolver,
   *  resolved ONCE in the constructor (PRESENT only when the option IS a
   *  function; ABSENT => the full catalog stands byte-identical). */
  #perimeterToolAvail: ((input: { tools: readonly string[] }) =>
    | { unavailable: readonly string[]; reason: string; alternatives?: readonly string[] }
    | undefined) | undefined;
  /** ALPHA-GOV-P1R-01 (P1-R04, SEAM): the deterministic-terminal-response
   *  gate, resolved ONCE in the constructor (ABSENT => baseline terminal
   *  text stands byte-identical). */
  #deterministicTerminal: boolean;
  /** ALPHA-GOV-ACCOUNTING-01 (REV-G-001-102): the LAST resolved accounting
   *  identity of this runtime. chat.ts resolves the deployment PER TURN; when
   *  the resolved identity CHANGED (model/tokenizer/provider change), the
   *  previous identity's accounting cache is INVALIDATED (item 5: invalidazione
   *  al cambio di modello o tokenizer). */
  #oiAccountingPrevIdentity?: import("./core/provider-backed-accounting.ts").ProviderBackedAccountingIdentity;
  constructor(opts: ChatOptions) { this.#opts = opts; this.#memSessionScoping = opts.memorySessionScoping === true; this.#authorRefusalClass = opts.authoritativeRefusalClassification === true; this.#perimeterToolAvail = typeof opts.perimeterToolAvailability === "function" ? opts.perimeterToolAvailability : undefined; this.#deterministicTerminal = opts.deterministicTerminalResponse === true; }

  /** Send a user message into a session and get the assistant reply (runs a bounded tool loop; appends both roles to the session log). */
  /** Fetch a public URL (web_fetch tool). Blocks private/loopback/link-local addresses. */
  async #webFetch(url: string): Promise<unknown> {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("web_fetch: only http(s) allowed");
    const h = u.hostname.toLowerCase();
    const blocked = h === "localhost" || h.startsWith("127.") || h.startsWith("10.") || h.startsWith("192.168.") || h.startsWith("0.") || h === "[::1]" || h === "::1" || h.endsWith(".local") || h.endsWith(".internal");
    if (blocked) throw new Error("web_fetch: private addresses are blocked");
    const res = await fetch(u, { signal: AbortSignal.timeout(30000), redirect: "follow", headers: { "user-agent": "O-Harness/1.0 (web_fetch)" } });
    const ct = res.headers.get("content-type") ?? "";
    const buf = Buffer.from(await res.arrayBuffer());
    const isText = ct.includes("text") || ct.includes("json") || ct.includes("xml") || ct.includes("javascript") || ct.includes("html");
    return { status: res.status, contentType: ct, size: buf.length, body: isText ? buf.toString("utf8").slice(0, 20000) : "(binary, " + buf.length + " bytes)" };
  }

  async chat(sessionId: string, message: string, opts: { effort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"; model?: string; signal?: AbortSignal; sourceDevice?: string; persona?: "core" | "dot"; principalId?: string; governedContext?: boolean; governedMemoryScope?: { conversationScopeKey: string; memorySubject: string }; toolless?: boolean; durableHook?: import("./core/durable-kernel.ts").DurableBoundaryHook; b003HolderId?: string; b003Resume?: { operatorId: string; authContext?: unknown; expectedEpoch?: number }; inferenceReservation?: (info: { turn: number; label: string; tokensCap?: number }, run: () => Promise<unknown>) => Promise<unknown> } = {}): Promise<{ text: string; entries: number; toolSteps?: ChatToolStep[] }> {
    const s = this.#opts.sessions.get(sessionId);
    if (!s) throw new Error("unknown session: " + sessionId);
    const resolved = this.#opts.settings.resolveDefault();
    if (!resolved) throw new Error("no default model configured (settings.default)");

    // F02 (ACTIVE-F02): resolve contextMode at runtime ENTRY, before any
    // inference. The OI path must NOT go through legacy generative context
    // preparation (rolling summary via chatOnce). Mode is resolved ONCE here
    // and reused throughout.
    const contextMode = this.#opts.contextMode ?? "legacy";

    // P1 (Phase 5D) + B002-F01 (REV-B-002-06): the SINGLE absolute deadline
    // for the WHOLE run. In DMR mode it is NOT privately computed by the
    // runtime: it is the mission's BOUND (journal-persisted) deadline,
    // adopted from the openMission binding below — there is NO second
    // divergent clock. Without a hook the runtime's single computation
    // stands (default runtime behavior unchanged).
    let oiRunDeadline = Date.now() + 30 * 60000;
    // B002-F01-R (REV-B-002-07): the identity this run executes under —
    // the invocation's AUTHENTICATED principal, validated against the
    // journal (a mismatch is REFUSED; NO substitution of the persisted
    // mission identity — it constrains, it never grants privileges).
    let oiBoundIdentity: import("./core/durable-kernel.ts").DurableBoundIdentity | undefined;
    // W01 (REV-B-003-04): the continuation seed built from the kernel's
    // RecoveryContext after an AUTHENTICATED resume — the cognitive loop
    // CONTINUES from the durable checkpoint (turn accounting is monotonic,
    // NEVER restarts at zero). ABSENT => the unchanged fresh-run behaviour.
    let continuationSeed: import("@o-harness/core").ContinuationSeed | undefined;

    // B002-W02/W03 (REV-B-002-03): the durable mission is opened BEFORE the
    // first cognitive activity (the user entry, the rolling-summary inference
    // or the OI loop) with the bound ACTUAL run identity; the cognitive
    // (non-dispatch) budget is PRE-committed before any activity consumes it.
    // B002-R01 (REV-B-002-04): in DMR (durableHook present) the lifecycle is
    // a BINDING precondition — a PARTIAL hook is refused at binding time, and
    // openMission/commitPreActivityBudget failures TERMINATE STRUCTURALLY
    // before any activity (no user entry, no inference, no legacy fallback).
    // Absent durableHook => ZERO behaviour change (default runtime unchanged).
    // B002-F01-R (REV-B-002-07): PER-INVOCATION hook — the invocation may
    // hand its OWN durable hook (two CONCURRENT invocations of ONE runtime
    // bind TWO isolated missions); absent => the runtime-level hook stands.
    const durableHook = opts.durableHook ?? this.#opts.durableHook;
    // B002-F01-R2 (REV-B-002-08): DMR is supported EXCLUSIVELY in OI mode —
    // the legacy path does not propagate the per-invocation hook to
    // finalization. The incompatible combination is refused EXPLICITLY at
    // entry (no DMR in legacy; no silent degradation).
    if (opts.durableHook && contextMode !== "oi") {
      throw new Error("B002-F01-R2: a PER-INVOCATION durable hook is only supported in OI context mode (the legacy path does not propagate the invocation hook to finalization) — refusing the incompatible combination at entry");
    }
    if (durableHook) {
      requireFullDurableHook(durableHook);
      const hookAny = durableHook as unknown as Record<string, any>;
      if (opts.b003Resume) {
        // W01 (REV-B-003-04) / W02-R (REV-B-003-05): the APPROVED MINIMAL
        // CONTINUATION PATH in the CURRENT runtime — authenticated resume
        // (OperatorAuthority + epoch CAS + ownership) => recovery context
        // (verifiable reconstruction from the journal + checkpoint) =>
        // continuation seed => OI cognitive loop (controlled replanning) =>
        // the existing durable boundary. No Ordis, no Tranche D — the
        // existing path completed.
        //
        // W02-R ORDER: the invocation's ACTUAL authenticated identity is
        // validated FIRST (the openMission binding refuses an impostor
        // principal/session against the persisted mission identity) and
        // ONLY THEN is the authenticated resume committed — a failed
        // identity validation consumes ZERO epoch and produces ZERO resume
        // side effects. A resume COMMITTED but a subsequent runtime
        // precondition failing RELEASES the ownership this invocation
        // acquired (no dangling execution).
        if (contextMode !== "oi") {
          throw new Error("B003-RESUME: a b003 resume continuation runs ONLY in OI context mode (the cognitive loop consumes the recovery context) — refusing the incompatible combination (fail closed)");
        }
        if (typeof hookAny.resumeMission !== "function" || typeof hookAny.buildRecoveryContext !== "function") {
          throw new Error("B003-RESUME: the durable hook does not expose resumeMission/buildRecoveryContext — the authenticated continuation path is unavailable (fail closed)");
        }
        // 1. IDENTITY FIRST: the per-invocation openMission binding (a
        // re-attach validates the persisted identity — READ_ONLY under
        // W02-R: it never acquires ownership).
        try {
          oiBoundIdentity = durableHook.openMission!({ principalId: opts.principalId, sessionId });
          oiRunDeadline = oiBoundIdentity.deadlineAt;
        } catch (err) {
          // Structured termination BEFORE activity: no user entry, no
          // summary, no inference, no fallback path exists.
          throw new Error("B002-R01: durable boundary precondition failed — mission lifecycle refused before any cognitive activity: " + String(err));
        }
        const missionId = hookAny.identity && hookAny.identity.missionId;
        if (typeof missionId !== "string" || missionId.length === 0) {
          throw new Error("B003-RESUME: the durable hook exposes no bound mission identity — continuation refused (fail closed)");
        }
        // 2. THEN the authenticated resume commit (OperatorAuthority + epoch
        // CAS + ownership; the kernel enforces the W06-R mandatory grants
        // surface and the W02-R active-execution refusal).
        const repResume = hookAny.resumeMission(missionId, {
          operatorId: opts.b003Resume.operatorId,
          authContext: opts.b003Resume.authContext,
          ...(opts.b003Resume.expectedEpoch !== undefined ? { expectedEpoch: opts.b003Resume.expectedEpoch } : {}),
        });
        if (!repResume || repResume.ok !== true) {
          throw new Error("B003-RESUME-REFUSED: " + (repResume && repResume.code ? repResume.code : "resume_refused") + ": " + (repResume && repResume.reason ? repResume.reason : "the authenticated resume was refused (zero journal writes)"));
        }
        // 3. The resume is COMMITTED — any subsequent runtime precondition
        // failure RELEASES the ownership this invocation acquired
        // (holder-verified; zero dangling execution).
        try {
          // W02: the ownership precondition is VERIFIED bound to the resumed
          // epoch before any cognitive activity (OwnershipExecutionPrecondition
          // — checkOwnership with the resume holder + epoch).
          if (typeof hookAny.ownershipPrecondition === "function") {
            const pre = hookAny.ownershipPrecondition();
            const chk = pre.checkOwnership({ missionId, callerHolderId: repResume.holderId, expectedEpoch: repResume.epoch });
            if (!chk.ok) {
              throw new Error("B003-RESUME: ownership precondition failed after resume — " + chk.reason);
            }
          }
          // W01: the recovery context is the VERIFIABLE RECONSTRUCTION the
          // loop consumes (cumulative progress, recovered observations,
          // resolved-effects history, work-unit lineage, durable budget
          // floors) — NEVER a restart at zero.
          const rc = hookAny.buildRecoveryContext(missionId);
          continuationSeed = {
            missionId,
            resumeEpoch: rc.resumeEpoch,
            seedTurnCount: rc.turnCount,
            seedTurnsCompleted: rc.turnsCompleted,
            recoveredObservations: rc.observations,
            resolvedEffects: rc.resolvedEffects,
            workUnits: rc.goal.workUnits,
          };
          try {
            this.#opts.broadcast?.("oi.continuation", {
              sessionId, missionId, resumeEpoch: continuationSeed.resumeEpoch,
              seedTurnCount: continuationSeed.seedTurnCount, seedTurnsCompleted: continuationSeed.seedTurnsCompleted,
              recoveredObservations: continuationSeed.recoveredObservations.length,
              resolvedEffects: continuationSeed.resolvedEffects.length,
              workUnits: continuationSeed.workUnits.length,
            });
          } catch { /* broadcast isolated */ }
          // The cognitive pre-activity budget commit happens BEFORE the loop
          // consumes anything (the ownership is verified above — W02-R:
          // cognitive activity without ownership is refused before the
          // precommit).
          durableHook.commitPreActivityBudget!(this.#opts.durableActivity ?? "chat.run.pre-activity");
        } catch (err) {
          // W02-R: the invocation terminates structurally AFTER a committed
          // resume — release ONLY the ownership this invocation holds.
          try {
            if (typeof hookAny.ownershipPrecondition === "function") {
              hookAny.ownershipPrecondition().releaseOwned({ missionId, holderId: repResume.holderId });
            }
          } catch { /* best effort */ }
          throw new Error("B003-RESUME-CONTINUATION-FAILED: " + String(err) + " — the resumed ownership was released (zero dangling execution)");
        }
      } else {
        // B-003 (§7 / binding conditions 1+3 / W02): the chat() BYPASS
        // PREVENTION gate. The kernel-side gate (b003EntryGate) LOADS THE
        // PERSISTED STATE FIRST and makes ownership a MANDATORY execution
        // precondition for b003-v1 missions: a normal chat() is NEVER an
        // execution path for a persisted mission (a NEW explicit
        // authenticated resume act — epoch CAS + fresh ownership — is
        // required; two invocations with the same holderId both passing is
        // structurally impossible). The gate keys off the MISSION's
        // persisted policy, never the current kernel enabled flag
        // (policy_downgrade FORBIDDEN). Missions WITHOUT the policy: the
        // unchanged B-002 behaviour. The seam is OPTIONAL (absent => no
        // change).
        const b003Gate = (durableHook as { b003EntryGate?: (callerHolderId?: string) => { ok: boolean; reason?: string } }).b003EntryGate;
        if (typeof b003Gate === "function") {
          const gate = b003Gate.call(durableHook, opts.b003HolderId);
          if (!gate.ok) {
            throw new Error("B003-CHAT-GATE: mission requires authenticated resume — §7: " + (gate.reason ?? "unresolved/quarantined or ownership held"));
          }
        }
        try {
          // B002-F01-R (REV-B-002-07): PER-INVOCATION identity binding — the
          // invocation's ACTUAL authenticated principal is handed to the
          // mission binding; a principal INCOMPATIBLE with the persisted
          // mission identity is REFUSED here (zero cognitive activity). The
          // SINGLE absolute deadline is the BOUND (persisted) one.
          oiBoundIdentity = durableHook.openMission!({ principalId: opts.principalId, sessionId });
          oiRunDeadline = oiBoundIdentity.deadlineAt;
          durableHook.commitPreActivityBudget!(this.#opts.durableActivity ?? "chat.run.pre-activity");
        } catch (err) {
          // Structured termination BEFORE activity: no user entry, no summary,
          // no inference, no fallback path exists.
          throw new Error("B002-R01: durable boundary precondition failed — mission lifecycle refused before any cognitive activity: " + String(err));
        }
      }
    }

    const firstChat = !s.entries.some((e2) => e2.kind === "chat" && (e2.data as any)?.role === "user");
    const userEntry = this.#opts.sessions.append(sessionId, { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: message } });
    this.#opts.broadcast?.("chat.message", { sessionId, entry: userEntry });
    if (firstChat) {
      // auto-title placeholder sessions from the first message (dsh-style)
      const placeholder = /^(main|session|chat( \d.*| \d*)?)$/.test((s.title ?? "").trim());
      if (placeholder) {
        const t = message.replace(/\s+/g, " ").trim().slice(0, 60) || "chat";
        if (this.#opts.sessions.rename(sessionId, t)) this.#opts.broadcast?.("sessions.changed", { sessionId, title: t });
      }
    }

    // context management: bounded verbatim tail + rolling summary (Letta/dsh-style)
    const chatEntries = s.entries.filter((e) => e.kind === "chat" && (e.data as any)?.role);
    const ls = [...s.entries].reverse().find((e) => e.kind === "summary");
    let summaryText = ls ? String((ls.data as any).text ?? "") : "";
    let verbatim = chatEntries.filter((e) => (e as any).seq > (ls ? (ls as any).seq : -1));
    // F02 (ACTIVE-F02): the OI path must NOT run the generative summarization
    // inference. It uses already-materialized summaries from the session
    // snapshot. Legacy/shadow modes keep the original rolling-summary behavior.
    if (contextMode !== "oi" && verbatim.length > SUMMARIZE_AT) {
      // fold everything but the last KEEP_VERBATIM entries into the rolling summary
      const old = verbatim.slice(0, verbatim.length - KEEP_VERBATIM);
      const convo = old.map((e) => (e.data as any).role + ": " + String((e.data as any).text ?? "").slice(0, 600)).join("\n");
      try {
        const r = await chatOnce({
          baseUrl: resolved.baseUrl, apiKey: resolved.apiKey, model: resolved.model.id, effort: "low",
          messages: [
            { role: "system", content: "Summarize the conversation excerpt into at most 6 dense bullet points. Merge with the previous summary if given (keep all durable facts, decisions, numbers, open questions). Reply with bullets only." },
            ...(summaryText ? [{ role: "user", content: "PREVIOUS SUMMARY:\n" + summaryText }] : []),
            { role: "user", content: "EXCERPT:\n" + convo },
          ],
        });
        summaryText = String(r?.choices?.[0]?.message?.content ?? "").trim() || summaryText || "(summary unavailable)";
      } catch { /* keep previous summary */ }
      const sEntry = this.#opts.sessions.append(sessionId, { ts: Date.now(), from: "assistant", kind: "summary", data: { text: summaryText } });
      this.#opts.broadcast?.("chat.summary", { sessionId, entry: sEntry });
      verbatim = chatEntries.filter((e) => (e as any).seq > (sEntry as any).seq);
      // the user message that triggered this call is always kept verbatim (it may predate the new summary)
      if (!verbatim.some((e) => (e as any).seq === (userEntry as any).seq)) verbatim.push(userEntry);
    }
    const history = verbatim.map((e) => ({ role: (e.data as any).role, content: String((e.data as any).text ?? "").slice(0, 4000) }));

    // memory context: recall relevant durable facts for the latest message
    // D-FCL-02: SCOPED acquisition -- a RUNTIME-RESOLVED governed turn acquires
    // memory ONLY within the principal's OWN scope (subject "principal:<id>");
    // an unattributable governed turn acquires NOTHING (fail closed -- NEVER
    // the unscoped legacy pool). The direct legacy turn is BIT-IDENTICAL.
    let memLine = "";
    try {
      const governed = opts.governedContext === true;
      const scopedPrincipal = typeof opts.principalId === "string" ? opts.principalId.trim() : "";
      // R09 (BC07): a CHANNEL-WIRED session acquires memory ONLY within the
      // channel-scoped key — sender-distinguished principal + conversation +
      // private/group separation (memoryScopeKey). A governed channel turn
      // WITHOUT a declared namespace acquires NOTHING (fail-closed — never
      // the unscoped pool, never another sender's namespace).
      const channelSeam = this.#opts.experimentalP14?.channel;
      if (governed && channelSeam) {
        const ns = channelSeam.memoryNamespace;
        if (typeof ns === "string" && ns.trim().length > 0) {
          // R20 (REV-G-001-47): on the ACTIVE governed channel path memory
          // authority is MANDATORY. The governed memory read is admitted ONLY
          // through evaluateChannelAction with a declared gate; an explicit denial,
          // an absent/unreadable policy, or an ABSENT gate ALL yield ZERO acquisition.
          // Opt-in governs activation of the P14 feature; once the governed path is
          // active its guarantees are not optional.
          const gate = channelSeam.memoryAuthority;
          let subject: string | undefined;
          if (gate && typeof gate.readAction === "string" && gate.readAction.trim().length > 0) {
            const decision = evaluateChannelAction(
              { binding: channelSeam.binding, action: gate.readAction, actionContract: { actionClass: "memory_read" }, memoryNamespace: ns },
              channelSeam.policy,
              channelSeam.associations ?? [],
            );
            if (decision.admitted) subject = decision.memoryScopeKey ?? memoryScopeKey(channelSeam.binding, ns);
          }
          // gate ABSENT => subject stays undefined => ZERO privileged acquisition
          // (R20: on the active governed channel path memory authority is MANDATORY).
          if (subject !== undefined) {
            // ISO-BC11-R1: UNIFORM governed recall -- with the session-scoping
            // seam ON, the channel recall honors the SAME COMMON visibility
            // allow list as the BC09 governed subject recall (the ONE COMMON
            // decision decideGovernedMemoryVisibility -- no divergent copy):
            // an absent/empty sessionId NEVER widens into other sessions'
            // private scopes. Seam ABSENT => the subject-only baseline stands
            // VERBATIM (byte-identical).
            const vis = decideGovernedMemoryVisibility({ scopingEnabled: this.#memSessionScoping, principalId: scopedPrincipal, sessionId });
            const hits = this.#opts.memory.search({ query: message, limit: 6, subject, ...(vis ? { visibility: { allow: vis.allow } } : {}) });
            if (hits.length) memLine = hits.map((h) => "- " + String((h as any).memory?.text ?? (h as any).text)).join("\n");
          }
        }
        // no declared namespace => fail-closed: ZERO acquisition.
      } else if (governed && scopedPrincipal) {
        // ALPHA-GOV-ISO-01 / ISO-BC09: with the session-scoping seam ON
        // (the production gateway enables it MANDATORILY) the governed
        // SUBJECT search ALSO honors the VISIBILITY dimension: a
        // conversation-PRIVATE record of ANOTHER session of the SAME
        // principal is NEVER surfaced. Admitted: (a) THIS session's
        // private scope and (b) the principal's PERSONAL scope
        // (cross-conversation personal continuity -- the ONLY
        // cross-conversation admission, and only for records that
        // THEMSELVES carry that personal visibility; a personal scope
        // without the principal's id is never a wildcard). An
        // absent/empty sessionId NEVER widens into other sessions'
        // private scopes (the ISO-BC08 discipline). Indeterminate-
        // visibility records are never auto-recalled (ISO-BC04). The
        // subject stays RUNTIME-derived ("principal:" + the runtime-
        // resolved principalId, which the production gateway derives
        // from the REAL auth context) -- a caller string grants NOTHING.
        // Seam ABSENT => the pre-fix subject-only baseline stands
        // VERBATIM (byte-identical; reversible).
        // ISO-BC11/BC13 uniformity: the decision is the ONE COMMON function
        // decideGovernedMemoryVisibility (core/memory-visibility.ts), shared
        // with the shadow.ts OI snapshot acquisition (BC11) and the
        // execution-adapter governed memory tools (BC13) -- NO divergent
        // copies. Seam ABSENT => undefined => the dimension is omitted =>
        // the baseline stands VERBATIM.
        const vis = decideGovernedMemoryVisibility({ scopingEnabled: this.#memSessionScoping, principalId: scopedPrincipal, sessionId });
        const hits = this.#opts.memory.search({
          query: message, limit: 6, subject: "principal:" + scopedPrincipal,
          ...(vis ? { visibility: { allow: vis.allow } } : {}),
        });
        if (hits.length) memLine = hits.map((h) => "- " + String((h as any).memory?.text ?? (h as any).text)).join("\n");
      } else if (!governed) {
        // ALPHA-GOV-ISO-01 / ISO-BC03+BC04: with the session-scoping seam ON
        // the LEGACY automatic recall is confined to THIS session's visibility
        // scope, and historical records with INDETERMINATE visibility (no
        // verifiable provenance) are EXCLUDED from automatic recall. Seam
        // ABSENT => the pre-fix unscoped baseline stands VERBATIM (the frozen
        // guarantees on the unscoped legacy acquisition are preserved).
        // ISO-BC08 guard: an ABSENT/EMPTY sessionId must NEVER widen into a
        // global recall. The session-scoped search runs ONLY with a concrete
        // non-empty session id; otherwise the automatic acquisition yields
        // ZERO results (prudent fail-closed). Seam ABSENT => the unscoped
        // baseline stands VERBATIM (frozen guarantee).
        const hits = this.#memSessionScoping
          ? (typeof sessionId === "string" && sessionId.length > 0
              ? this.#opts.memory.search({ query: message, limit: 6, visibility: { allow: [{ kind: "session" as const, id: sessionId }] } })
              : [])
          : this.#opts.memory.search({ query: message, limit: 6 });
        if (hits.length) memLine = hits.map((h) => "- " + String((h as any).memory?.text ?? (h as any).text)).join("\n");
      }
      // governed && no attributable principal => fail closed: ZERO acquisition.
    } catch { /* memory optional */ }
    const contextBlock = (summaryText ? "SUMMARY OF EARLIER TURNS:\n" + summaryText + "\n\n" : "") +
      (memLine ? "CONTEXT (durable user memory):\n" + memLine + "\n\n" : "") +
      "Current time: " + new Date().toISOString();
    // environment: where the assistant runs, which devices exist, where the user is writing from
    const envLines: string[] = [];
    try {
      const h = this.#opts.host?.();
      if (h) envLines.push("Gateway host: " + h.hostname + " (" + h.platform + "/" + h.arch + "). Tools without a device prefix (exec, read_file, write_file, edit_file, process) run there on the gateway.");
    } catch { /* host unknown */ }
    try {
      const devs = (this.#opts.devices?.() ?? []).filter((d) => d.status !== "offline");
      if (devs.length) {
        envLines.push("Connected devices:");
        for (const d of devs) {
          const m = (d.meta ?? {}) as Record<string, unknown>;
          const bits = [d.kind + (m.platform ? "/" + String(m.platform) : ""), m.hostname ? "host=" + String(m.hostname) : "", (d.capabilities ?? []).length ? "caps=" + (d.capabilities ?? []).join(",") : ""].filter(Boolean).join(" ");
          envLines.push("- " + d.id + " (name: " + d.name + ") " + bits);
        }
        envLines.push("To act on another device, call <deviceId>:exec / <deviceId>:read_file / <deviceId>:write_file / <deviceId>:<offered-tool>. Device calls reach the device over its connection (LAN direct or gateway channel).");
      }
    } catch { /* devices optional */ }
    const src = opts.sourceDevice ? (this.#opts.devices?.() ?? []).find((d) => d.id === opts.sourceDevice) : undefined;
    if (src) {
      const sm = (src.meta ?? {}) as Record<string, unknown>;
      envLines.push("The user is writing THIS message from device id=" + src.id + " (name: " + src.name + ", kind: " + src.kind + (sm.platform ? ", platform " + String(sm.platform) : "") + (sm.hostname ? ", host " + String(sm.hostname) : "") + "). For personal questions (calendar, notes, what they are doing on that device) prefer that device's tools, and use <deviceId>:notify to get their attention there.");
    }
    const projects = this.#opts.projects?.() ?? [];
    const myProject = this.#opts.projectOf?.(sessionId);
    if (myProject) {
      envLines.push("Project: " + myProject.name + (myProject.notes ? " — " + myProject.notes : "") + ". This session belongs to that project; keep answers scoped to it and record durable discoveries with project_note.");
    } else if (projects.length) {
      try {
        const conns = this.#opts.connections?.() ?? [];
        if (conns.length) {
          envLines.push("Connections (integrations configured by you): " + conns.map((c) => c.name + " [" + c.kind + ", " + c.status + "]").join(", ") + ". Use connection_list/connection_set/connection_remove to manage them.");
        }
      } catch { /* connections optional */ }
      envLines.push("Projects (work units): " + projects.map((p) => p.name).join(", ") + ". Use project_list for details.");
    }
    const environment = envLines.length ? "ENVIRONMENT (where you and the user are):" + "\n" + envLines.join("\n") + "\n\n" : "";

    // F03 (ACTIVE-F03) + LOOP-F03 (Phase 4): tool definitions AND the device-tool
    // registry are built from the LIVE device state via the single shared builder,
    // so the authoritative validation sees the FULL catalog and the adapter never
    // dispatches against a stale or name-mismatched registry.
    const { toolDefs: builtToolDefs, deviceToolNames: builtDeviceToolNames } = this.#buildRegistry();
    // D-RG03: the TOOL-LESS cognitive review turn offers NO tools -- the
    // EMPTY catalog IS the boundary (the authoritative validation sees it
    // and NO tool call can ever dispatch). The governed/legacy chat
    // surface is UNCHANGED (the flag rides the invocation's own wiring).
    const toolless = opts.toolless === true;
    // ALPHA-GOV-P1R-01 (P1-R02, SEAM, reversible): the perimeter-aware
    // catalog. When the HOST resolver reports that the ACTIVE perimeter
    // renders tools unconditionally not invokable (e.g. exec/process under
    // an active workspace scope), those definitions are EXCLUDED from THIS
    // turn's catalog, so the model knows the authorized alternatives BEFORE
    // planning (not after a refusal). The resolver is GUIDANCE ONLY: the
    // dispatch-time perimeter still enforces EVERY dispatch — a model that
    // emits an excluded tool is still refused at the boundary (R01
    // classifies the refusal authoritatively; R03 re-plans it). Resolver
    // ABSENT / not a function / returning undefined / throwing => the FULL
    // catalog stands byte-identical (a throwing resolver degrades to the
    // baseline: enforcement lives at the boundary, never here).
    let turnToolDefs = toolless ? [] : builtToolDefs;
    let perimeterRepresentation: Record<string, unknown> | undefined;
    if (this.#perimeterToolAvail && !toolless) {
      try {
        const rep = this.#perimeterToolAvail({ tools: builtToolDefs.map((t) => String(t?.function?.name ?? "")) });
        if (rep && Array.isArray(rep.unavailable) && rep.unavailable.length > 0) {
          const unavail = new Set(rep.unavailable.map(String));
          const excludedNames = builtToolDefs.map((t) => String(t?.function?.name ?? "")).filter((n) => unavail.has(n));
          if (excludedNames.length > 0) {
            turnToolDefs = builtToolDefs.filter((t) => !unavail.has(String(t?.function?.name ?? "")));
            perimeterRepresentation = {
              perimeter: "active-perimeter-tool-availability",
              tools: excludedNames.map((n) => describePerimeterToolState(n, String(rep.reason ?? ""))),
              authorizedAlternatives: Array.isArray(rep.alternatives) ? rep.alternatives.map(String) : [],
              reason: String(rep.reason ?? ""),
            };
          }
        }
      } catch {
        // The resolver NEVER influences execution: a throwing resolver
        // degrades to the FULL catalog (the dispatch boundary still
        // enforces the perimeter — fail-closed at the boundary, not here).
        turnToolDefs = toolless ? [] : builtToolDefs;
        perimeterRepresentation = undefined;
      }
    }
    const toolDefs = turnToolDefs;
    const deviceToolNames = toolless ? new Map() : builtDeviceToolNames;

    // --- OI A-004 Step 04: ContextMode + Authoritative Context ---
    // S01: explicit mode selector (default legacy). S02: broadcast errors isolated.
    // S03: single immutable shared snapshot. F01: deep-frozen. F02: atomic grants.
    // Step 04: 'oi' mode now uses AuthoritativeContext (fail-closed, role-preserving).
    // F02 (ACTIVE-F02): contextMode was resolved at runtime ENTRY (line ~262).

    // F06 residual (REV-A-004-STEP-04-04): resolve ONE effective deployment
    // from which ALL request properties (endpoint, credentials, model, limits)
    // are derived. When opts.model selects a specific model, we must find the
    // provider+model that ACTUALLY owns it; the HTTP request then uses THAT
    // provider's baseUrl/apiKey, not the default provider's.
    //
    // Rules required:
    //   - unresolved or ambiguous model selection -> explicit error (fail-closed)
    //   - present-but-invalid deployment config -> explicit error
    //   - absent config -> fall back to provider/assumed (gate fails closed)
    const requestedModelId = opts.model; // undefined => default model
    let effectiveBaseUrl: string = resolved.baseUrl;
    let effectiveApiKey: string | undefined = resolved.apiKey;
    let effectiveModelId: string = resolved.model.id;
    let effectiveProviderId: string = (resolved as any).provider?.id ?? "unknown";
    let activeModelEntry: import("./models.ts").ModelEntry = resolved.model;
    let activeProviderEntry: import("./models.ts").ProviderConfig | undefined = (resolved as any).provider;

    if (requestedModelId !== undefined && requestedModelId !== resolved.model.id) {
      // Resolve the ACTUAL provider+model across all providers.
      const settings = (this.#opts.settings as any).get?.() as { providers?: import("./models.ts").ProviderConfig[] } | undefined;
      let foundProvider: import("./models.ts").ProviderConfig | undefined;
      let foundModel: import("./models.ts").ModelEntry | undefined;
      for (const p of settings?.providers ?? []) {
        const m = p.models?.find((x) => x.id === requestedModelId);
        if (m) {
          if (foundModel) {
            // Ambiguous: the same model id exists under multiple providers.
            throw new Error(
              "OI deployment resolution: model '" + requestedModelId + "' is ambiguous (found under provider '" + foundProvider!.id + "' and '" + p.id + "'). Specify the provider or remove the duplicate."
            );
          }
          foundProvider = p; foundModel = m;
        }
      }
      if (!foundModel || !foundProvider) {
        // Unresolved: the requested model is not in any provider's catalog.
        throw new Error(
          "OI deployment resolution: model '" + requestedModelId + "' not found in any provider catalog. Refusing to fall back to the default model (fail-closed)."
        );
      }
      activeModelEntry = foundModel;
      activeProviderEntry = foundProvider;
      effectiveBaseUrl = foundProvider.baseUrl;
      effectiveApiKey = foundProvider.apiKey;
      effectiveModelId = foundModel.id;
      effectiveProviderId = foundProvider.id;
    }

    const modelExtra = ((activeModelEntry as any).extra ?? {}) as Record<string, unknown>;
    const providerExtra = ((activeProviderEntry as any)?.extra ?? {}) as Record<string, unknown>;
    // F06 residual: numeric limit validation. Present-but-invalid config is an
    // EXPLICIT error (not silently ignored); absent config falls through.
    const validateLimit = (v: unknown, label: string): v is number => {
      if (v === undefined || v === null) return false; // absent -> ok, falls through
      if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) {
        throw new Error("OI deployment config: '" + label + "' is present but invalid (must be a safe positive integer). Got: " + JSON.stringify(v));
      }
      return true;
    };
    const oiDeploymentConfig: Record<string, unknown> = {};
    if (validateLimit(modelExtra.contextWindow, "model.extra.contextWindow")) oiDeploymentConfig.providerContextWindow = modelExtra.contextWindow;
    if (validateLimit(modelExtra.maxOutputTokens, "model.extra.maxOutputTokens")) oiDeploymentConfig.providerMaxOutputTokens = modelExtra.maxOutputTokens;
    if (validateLimit(providerExtra.configuredContextWindow, "provider.extra.configuredContextWindow")) oiDeploymentConfig.configuredContextWindow = providerExtra.configuredContextWindow;
    if (validateLimit(providerExtra.configuredMaxOutputTokens, "provider.extra.configuredMaxOutputTokens")) oiDeploymentConfig.configuredMaxOutputTokens = providerExtra.configuredMaxOutputTokens;
    // Session output reserve: operator-configurable via provider extra, else
    // the model family default reserve is resolved downstream.
    const oiSessionOutputReserve = validateLimit(providerExtra.sessionOutputReserve, "provider.extra.sessionOutputReserve")
      ? providerExtra.sessionOutputReserve
      : undefined;

    let oiAuthoritativeResult: import("./core/authoritative-context.ts").AuthoritativeResult | undefined;
    let oiShadowResult: import("./core/shadow.ts").ShadowResult | undefined;
    // ACCOUNTING-BC01 (REV-G-001-103 §1): the provider-backed accounting
    // instance prepared for THIS turn (per-identity unit cache, bounded
    // second pass + loop re-prepass). Hoisted to function scope so the
    // COGNITIVE LOOP can re-prepass the units of every CHANGED payload:
    // the authoritative count is applied to every subsequent request of the
    // agent loop. Absent => an explicitly injected accounting adapter or
    // the legacy path (unchanged).
    let oiAccountingSeam: import("./core/provider-backed-accounting.ts").ProviderBackedAccounting | undefined;
    // TR-F01/TR-05 (Phase 5): the shared EXECUTION CONTEXT for the OI path. Built
    // from the live dispatch gate + a trusted elementary-op resolver + the
    // authenticated principal. Its authorize() is wired into the gateway as the
    // LIVE dispatch authorizer so a FALLBACK dispatch is rechecked (NOT defaulted).
    let oiExecutionContext: ExecutionContext | undefined;
    // AUTH-F01/F02 (Phase 5): trusted principal + live dispatch gate for the OI path.
    // AUTH-F02: NO implicit "owner" fallback. The principal is bound from the
    // RUNTIME-authenticated identity (effOpts.principalId, supplied by the
    // gateway from the real auth context). Absent -> the gate fails CLOSED.
    let oiDispatchGate: ReturnType<typeof createDispatchGate> | undefined;
    let oiPrincipalId: string | undefined;
    // P1 (Phase 5D) + B002-F01 (REV-B-002-06): oiRunDeadline is declared
    // ONCE at the run ENTRY (before the durable binding block): in DMR it
    // is the BOUND (journal-persisted) deadline adopted from openMission;
    // without a hook it is the runtime's single 30-min computation. No
    // second clock exists anywhere in the run.

    if (contextMode === "oi") {
      // ACTIVE-01..10: Authoritative OI Context path.
      // Pipeline: Resolve Deployment -> Acquire Snapshot -> Compile Context ->
      //   Serialize Provider Request -> Validate Complete Budget ->
      //   VALID: provider invocation / INVALID: fail-closed, no fallback.
      try {
        const { buildShadowSnapshot } = await import("./core/shadow.ts");
        const { buildAuthoritativeContext } = await import("./core/authoritative-context.ts");
        // R23 (REV-G-001-49): CONVERSATION-SCOPED OI memory acquisition. The
        // subject is resolved from the FULL host-verified binding through the SAME
        // primitives as the legacy governed channel block: evaluateChannelAction
        // enforces the CURRENT read policy (namespace readable / group authorized);
        // the resolved subject IS memoryScopeKey(binding, ns) -- principal + channel
        // + account + conversation + private/group + namespace. NO identity is
        // fabricated: derivePrincipal(binding) remains the canonical principal; the
        // scope key is the context-bound SUBJECT anchor, never a made-up
        // principalId. Opt-in / reversible: the channel seam ABSENT (the production
        // gateway wires none) => oiMemorySubject ABSENT => the snapshot's D-RG02
        // principal-scoped acquisition stays bit-equivalent. Seam PRESENT (a governed
        // channel session) => fail-closed: an absent gate, an absent namespace or a
        // policy denial all resolve to an explicit EMPTY subject => ZERO acquisition
        // (R20 discipline), never a silent fallback.
        const oiChannelSeam = this.#opts.experimentalP14?.channel;
        let oiMemorySubject: string | undefined = undefined;
        if (opts.governedContext === true && oiChannelSeam) {
          const ns = oiChannelSeam.memoryNamespace;
          const gate = oiChannelSeam.memoryAuthority;
          if (typeof ns === "string" && ns.trim().length > 0
              && gate && typeof gate.readAction === "string" && gate.readAction.trim().length > 0) {
            const decision = evaluateChannelAction(
              { binding: oiChannelSeam.binding, action: gate.readAction, actionContract: { actionClass: "memory_read" }, memoryNamespace: ns },
              oiChannelSeam.policy,
              oiChannelSeam.associations ?? [],
            );
            oiMemorySubject = decision.admitted ? (decision.memoryScopeKey ?? memoryScopeKey(oiChannelSeam.binding, ns)) : "";
          } else {
            // gate ABSENT or namespace ABSENT => fail-closed ZERO acquisition (R20).
            oiMemorySubject = "";
          }
        }

        // Acquire immutable snapshot (shared with legacy path, F02 atomic).
        // AUTH-F02 (Phase 5): bind the RUNTIME-authenticated principal into the
        // snapshot's identity. The gateway supplies it from the real auth context
        // (admin token -> "admin", paired device -> its deviceId). Absent -> the
        // identity is "unauthenticated" and the dispatch gate fails CLOSED.
        const snapshot = buildShadowSnapshot({
          sessions: this.#opts.sessions,
          sessionId,
          memory: this.#opts.memory,
          grants: this.#opts.grants,
          devices: this.#opts.devices,
          host: this.#opts.host,
          memoryQuery: message,
          // AUTH-F02: the principal is on the ORIGINAL opts param (effOpts is
          // defined later, after the OI block — using it here would be a TDZ error).
          // B002-F01-R (REV-B-002-07): NO identity substitution — the
          // snapshot binds the invocation's ACTUAL authenticated principal.
          // The persisted mission identity is a CONSTRAINT validated at
          // openMission (a mismatch is refused), never an authorization to
          // operate with the mission's privileges.
          principalId: opts.principalId,
          // D-RG02: UNIFORM governed semantics in the OI snapshot -- the
          // governed flag rides the invocation's OWN resolved context (a
          // governed invocation with NO principal acquires NOTHING; the
          // legacy snapshot is UNCHANGED).
          governed: opts.governedContext === true,
          // R23 (REV-G-001-49): conversation-scoped acquisition subject resolved from
          // the FULL binding (oiMemorySubject). ABSENT => D-RG02 principal-scoped
          // baseline; an explicit EMPTY subject => ZERO acquisition (fail-closed).
          ...(oiMemorySubject !== undefined ? { memorySubject: oiMemorySubject } : {}),
          // ISO-BC11: the governed memory VISIBILITY seam -- the SAME COMMON
          // decision as the BC09 governed recall and the BC13 memory tools
          // (core/memory-visibility.ts; no divergent copies). ABSENT => the
          // snapshot's subject-only acquisition stands VERBATIM (byte-identical
          // baseline).
          ...(this.#memSessionScoping ? { memoryVisibilityScoping: true } : {}),
        });

        // Resolve deployment for the ACTUAL model used in this request (ACTIVE-08).
        // In step 04, we use the settings to determine provider/model.
        // For authoritative mode, we require configured or provider limits.

        // F01 (ACTIVE-F01): accounting accuracy is bound to the actual
        // accounting adapter (this.#opts.accountingAdapter if injected, else the
        // default deployed model-family estimator). NOT a model-family heuristic
        // and NOT a hardcoded flag.
        // F03: tools are the FULL tool catalog (toolDefs built before this block),
        // so validation sees the complete payload.
        // F04: systemPrompt (CHAT_SYSTEM) is passed so it becomes the first
        // system message in the authoritative path.
        // F06 (ACTIVE-F06): NO hardcoded deployment limits. Limits are resolved
        // from the trusted runtime configuration (the resolved provider/model and
        // the optional operator config), not hardcoded 32768/2048. The provider
        // cap is exercised THROUGH ChatRuntime (see E2E-07).
        const injectedAccountingAdapter = this.#opts.accountingAdapter;
        if (process.env.OI_P1BC_DEBUG) { try { process.stderr.write("[OI-ACC] injected=" + (injectedAccountingAdapter ? (injectedAccountingAdapter.accuracy + "/" + injectedAccountingAdapter.id) : "UNDEFINED") + "\n"); } catch {} }
        // ALPHA-GOV-ACCOUNTING-01 (REV-G-001-102): provider-backed accounting.
        // The provider tokenizer (endpoint provider /tokenize — the AUTHORITATIVE
        // counter for the served model, e.g. vLLM on http://127.0.0.1:8000/v1 for
        // qwen4-35b) is REUSED via core/provider-backed-accounting.ts: an ASYNC
        // pre-pass counts the accounting units (system prompt + messages + tool
        // defs) and populates an identity-keyed cache
        // (providerId+modelId+baseUrl+servedModelId+tokenizerId); the synchronous
        // AccountingAdapter handed to buildAuthoritativeContext reads that cache.
        // If the pre-pass/provider tokenizer is unavailable or fails, the adapter's
        // honest accuracy stays "estimated" and the ACTIVE-03 gate fails
        // EXPLICITLY as today (NO silent fallback, the gate is UNTOUCHED). An
        // explicitly injected adapter (the existing config.accountingAdapter
        // seam) WINS — this pre-pass only fills the default gap.
        let oiAccountingAdapter = injectedAccountingAdapter;
        let oiAccounting: import("./core/provider-backed-accounting.ts").ProviderBackedAccounting | undefined;
        // REV-G-001-106 P3(a): timing ADDITIVO delle fasi accounting/compile
        // (ms, performance.now — orologio monotono). Campi diagnostici puri:
        // NESSUN nuovo sottosistema, nessun cambiamento di comportamento.
        let oiPrepassMs: number | undefined;
        let oiSecondPassMs: number | undefined;
        if (!injectedAccountingAdapter) {
          const {
            prepareProviderBackedAccounting,
            invalidateProviderBackedAccountingCache,
            providerBackedAccountingIdentityKey,
          } = await import("./core/provider-backed-accounting.ts");
          const oiAccountIdentity: import("./core/provider-backed-accounting.ts").ProviderBackedAccountingIdentity = {
            providerId: effectiveProviderId,
            modelId: effectiveModelId,
            baseUrl: effectiveBaseUrl,
            servedModelId: effectiveModelId,
            tokenizerId: "provider-tokenize",
          };
          // Item 5: the deployment is resolved PER TURN above (ACTIVE-08). When
          // the resolved identity CHANGED, the previous identity's accounting
          // cache is invalidated (recreated fresh — no stale evidence across
          // model/tokenizer changes; a changed key alone would already yield a
          // different cache, this makes the invalidation EXPLICIT).
          if (this.#oiAccountingPrevIdentity !== undefined
              && providerBackedAccountingIdentityKey(this.#oiAccountingPrevIdentity) !== providerBackedAccountingIdentityKey(oiAccountIdentity)) {
            invalidateProviderBackedAccountingCache(this.#oiAccountingPrevIdentity);
          }
          this.#oiAccountingPrevIdentity = oiAccountIdentity;
          // Item 2: ASYNC pre-pass BEFORE buildAuthoritativeContext — the
          // provider tokenizer counts the units; the cache is keyed per identity.
          // REV-G-001-106 P3(a): prepassMs = DURATA REALE del pre-pass
          // (orologio monotono; campo diagnostico ADDITIVO).
          const oiPrepassT0 = performance.now();
          oiAccounting = await prepareProviderBackedAccounting({
            identity: oiAccountIdentity,
            units: [
              CHAT_SYSTEM,
              message,
              JSON.stringify(toolDefs),
              ...history.slice(-20).map((h) => h.content),
            ],
            signal: opts.signal,
            deadlineAt: oiRunDeadline,
          });
          oiPrepassMs = Math.round((performance.now() - oiPrepassT0) * 100) / 100;
          oiAccountingAdapter = oiAccounting.adapter;
          oiAccountingSeam = oiAccounting; // ACCOUNTING-BC01: visible to the cognitive loop (re-prepass)
          // ACCOUNTING-BC01 (REV-G-001-103 §1, COMPILATION phase): the
          // compile must NEVER present a heuristic estimate as an exact
          // count. The compilation units MISSING from the per-identity cache
          // are counted by a BOUNDED ASYNC SECOND PASS (max 64 additional
          // units, max ONE pass per turn) BEFORE buildAuthoritativeContext:
          // system prompt + current message + tool defs (name/description/
          // parameters) + history BEYOND the 20 messages covered by the
          // pre-pass. Units still missing afterwards => the adapter's
          // accuracy degrades to "estimated" for this turn => the ACTIVE-03
          // gate fails EXPLICITLY (no silent fallback, gate untouched).
          const oiCompileUnits: string[] = [
            CHAT_SYSTEM,
            message,
            ...toolDefs.flatMap((t) => {
              const fn = (t as any)?.function ?? {};
              const parts: string[] = [String(fn.name ?? ""), String(fn.description ?? "")];
              if (fn.parameters !== undefined) {
                try { parts.push(JSON.stringify(fn.parameters)); } catch { /* non-serializable: skipped */ }
              }
              return parts.filter((s) => s.length > 0);
            }),
            ...history.slice(0, Math.max(0, history.length - 20)).map((h) => h.content).filter((c) => c.length > 0),
          ];
          const oiSecondPass = await oiAccounting.boundedSecondPass(oiCompileUnits, {
            signal: opts.signal,
            deadlineAt: oiRunDeadline,
          });
          // REV-G-001-106 P3(a): secondPassMs dal risultato dell'adapter
          // (BoundedSecondPassResult.durationMs — orologio monotono).
          oiSecondPassMs = oiSecondPass.durationMs;
          // Explicit, visible diagnostics (NO silent degradation): the
          // honest demotion (if any) is broadcast AND enforced by the
          // ACTIVE-03 gate inside buildAuthoritativeContext.
          try {
            this.#opts.broadcast?.("oi.accounting.second_pass", {
              sessionId,
              mode: contextMode,
              requested: oiSecondPass.requested,
              counted: oiSecondPass.counted,
              stillMissing: oiSecondPass.stillMissing,
              capApplied: oiSecondPass.capApplied,
              passUsed: oiSecondPass.passUsed,
              // REV-G-001-107 P4: ADDITIVE — unità RIUSATE dalla cache
              // (già conteggiate: nessuna nuova HTTP call) e pressione
              // della cache (espulsioni per bound; 0 = nessuna unità già
              // conteggiata espulsa: bound 1024 > cap 512).
              reused: oiSecondPass.reused,
              cacheEvictions: oiAccounting.diagnostics().cacheEvictions,
              diagnostic: oiSecondPass.diagnostic,
              degraded: oiAccounting.diagnostics().degraded,
              accuracy: oiAccounting.adapter.accuracy,
            });
          } catch { /* S02: broadcast failure isolated */ }
        }
        // REV-G-001-106 P3(a): compileMs = DURATA REALE della compilazione
        // del contesto autorevole (orologio monotono; campo diagnostico
        // ADDITIVO).
        const oiCompileT0 = performance.now();
        const oiResult = await buildAuthoritativeContext({
          snapshot,
          deployment: {
            providerId: effectiveProviderId,
            modelId: effectiveModelId,
            // F06: no hardcoded limits. Operator config (if any) is read from
            // the settings; absent -> provider/assumed resolution inside
            // buildAuthoritativeContext. The provider cap is applied there.
            ...(oiDeploymentConfig ?? {}),
          },
          runtimeConfig: {
            // F06: only reserve preferences are consumed; the resolved deployment
            // instance is authoritative (divergence structurally impossible).
            sessionOutputReserve: oiSessionOutputReserve,
          },
          currentUserMessage: message,
          tools: toolDefs, // F03: full tool catalog for validation
          // F01: the accounting adapter is the SINGLE source of accounting.
          // buildAuthoritativeContext uses it for the accuracy gate AND for all
          // token counting (compile + validation). No separate tokenizer is passed.
          accountingAdapter: oiAccountingAdapter, // F01: injected adapter (or default estimator)
          systemPrompt: CHAT_SYSTEM, // F04: assistant identity instructions
          contextBudget: { maxTokens: 4000 },
        });

        oiAuthoritativeResult = oiResult;
        const oiCompileMs = Math.round((performance.now() - oiCompileT0) * 100) / 100;

        // Broadcast diagnostics (S02: isolated).
        try {
          for (const d of oiResult.diagnostics) {
            this.#opts.broadcast?.("oi.authoritative", { sessionId, mode: contextMode, diagnostic: d, ok: oiResult.ok, compileCompleted: oiResult.compileCompleted });
          }
        } catch { /* S02: broadcast failure isolated */ }

        // REV-G-001-106 P3(a): broadcast ADDITIVO dei timing della fase di
        // compilazione (prepass / secondPass / compile) — campi diagnostici
        // puri. Emesso ANCHE quando la compilazione fallisce (fail-visible:
        // il timing resta osservabile sul percorso fail-closed).
        try {
          this.#opts.broadcast?.("oi.accounting.timing", {
            sessionId,
            mode: contextMode,
            phase: "compile",
            ...(oiPrepassMs !== undefined ? { prepassMs: oiPrepassMs } : {}),
            ...(oiSecondPassMs !== undefined ? { secondPassMs: oiSecondPassMs } : {}),
            compileMs: oiCompileMs,
          });
        } catch { /* S02: broadcast failure isolated */ }

        // ACTIVE-02 + ACTIVE-09: compile failure -> fail-closed, NO fallback to legacy.
        if (process.env.OI_P1BC_DEBUG && !oiResult.ok) { try { process.stderr.write("[OI-ERR] " + oiResult.errors.join(" | ") + "\n"); } catch {} }
        if (!oiResult.ok) {
          throw new Error(
            "OI authoritative context failed (fail-closed, no fallback): " +
            oiResult.errors.join("; ")
          );
        }

        // ALPHA-GOV-ACCOUNTING-01 (item 4 + item 6): FINAL validation of the
        // COMPLETE payload via the SAME provider tokenizer that populated the
        // accounting cache. Exceeds the resolvable limit => fail-closed with
        // EXPLICIT diagnostics. The diagnostics SEPARATE the model's
        // contextLimit (from the deployment) from KV cache availability
        // (declared "non verificata" — NO probe is invented).
        if (oiAccounting && oiResult.request) {
          const oiReq = oiResult.request;
          const oiFinalBudget = oiReq.budget;
          const oiFinalValidation = await oiAccounting.validateFullPayload(
            {
              messages: oiReq.messages.map((m) => ({ role: m.role, content: m.content })),
              tools: toolDefs,
            },
            {
              outputReserve: oiFinalBudget.outputReserve,
              ...((oiDeploymentConfig.configuredContextWindow as number | undefined) !== undefined
                ? { configuredContextWindow: oiDeploymentConfig.configuredContextWindow as number }
                : {}),
              signal: opts.signal,
              deadlineAt: oiRunDeadline,
            },
          );
          // Item 6: explicit diagnostics — contextLimit vs kvCacheAvailability.
          try {
            this.#opts.broadcast?.("oi.accounting", {
              sessionId,
              mode: contextMode,
              accounting: oiAccounting.diagnostics({
                contextLimit: {
                  value: oiReq.deployment.contextWindow,
                  source: oiReq.deployment.limitSource === "configured" || oiReq.deployment.limitSource === "provider"
                    ? oiReq.deployment.limitSource
                    : "unknown",
                },
              }),
              finalValidation: {
                status: oiFinalValidation.status,
                providerInputTokens: oiFinalValidation.providerInputTokens,
                effectiveContextWindow: oiFinalValidation.effectiveContextWindow,
                fits: oiFinalValidation.fits,
                diagnostic: oiFinalValidation.diagnostic,
              },
            });
          } catch { /* S02: broadcast failure isolated */ }
          if (process.env.OI_P1BC_DEBUG) { try { process.stderr.write("[OI-FINALVAL] status=" + oiFinalValidation.status + " fits=" + oiFinalValidation.fits + " diag=" + oiFinalValidation.diagnostic + "\n"); } catch {} }
          if (oiFinalValidation.status !== "exact" || oiFinalValidation.fits !== true) {
            // Fail-closed with explicit diagnostics: the provider count of the
            // COMPLETE wire payload exceeds the resolvable limit (or the
            // provider tokenizer is unavailable => NO exact claim is possible).
            throw new Error(
              "OI authoritative context: COMPLETE payload validation via provider tokenizer failed (fail-closed, no fallback): status=" + oiFinalValidation.status +
              (oiFinalValidation.diagnostic ? " — " + oiFinalValidation.diagnostic : "") +
              (oiFinalValidation.providerInputTokens !== null ? " providerInput=" + String(oiFinalValidation.providerInputTokens) + "tok" : "") +
              ", effectiveContextWindow=" + String(oiFinalValidation.effectiveContextWindow) + "tok, outputReserve=" + oiFinalBudget.outputReserve + "tok. " +
              "contextLimit (model/deployment): " + String(oiReq.deployment.contextWindow) + "tok (" + oiReq.deployment.limitSource + "); KV cache availability: NON VERIFICATA (nessuna sonda eseguita)."
            );
          }
        }

        // ACTIVE-01: provider receives actually-compiled ContextView.
        // ACTIVE-05: roles + provenance preserved (NOT concatenated).
        // The messages are already role-preserving from serializeViewToMessages.
        // We use them directly, plus the current user message is already included.

        // AUTH-F01/F02 (Phase 5): the dispatch gate rechecks authorization LIVE
        // (no cache — authorization_cache_TTL forbidden) immediately before every
        // privileged dispatch. The gate operates on the ACTUAL TARGET (resolved in
        // act() via resolveDispatchTarget), for BOTH local and remote operations,
        // and the principal comes from the trusted identity source (the snapshot),
        // never from the planner or the conversation.
        // AUTH-F01: a local operation is permitted only when the explicit policy
        // (localOps) lists it — NOT "any local op is allowed". The policy below is
        // conservative: only genuinely read-only local tools are auto-permitted;
        // mutating local tools (exec, write_file, edit_file, ...) are NOT.
        // AUTH-F02: the principal is the RUNTIME-authenticated identity bound from
        // effOpts.principalId. NO implicit "owner" fallback.
        if (process.env.OI_P1BC_DEBUG) { try { process.stderr.write("[OI-REACHED-PRINCIPAL]\n"); } catch {} }
        const principal = snapshot.authority.status === "available"
          ? (snapshot.authority.identity as { principalId?: string }).principalId
          : undefined;
        oiPrincipalId = principal; // may be undefined -> gate fails closed
        if (this.#opts.grants) {
          // EXEC-F03 (Phase 5C): the local-op policy is PRINCIPAL-SPECIFIC when
          // the runtime wires localOpsForPrincipal (the gateway derives it from
          // the existing roles/scopes). Otherwise the conservative default.
          const localOps = this.#opts.localOpsForPrincipal
            ? this.#opts.localOpsForPrincipal(oiPrincipalId ?? "")
            : LOCAL_LOCAL_OPS;
          // EXEC-F03 (Phase 5D): the principal policy is the MAXIMUM CEILING of
          // usable local authorizations. A grants entry is a permission WITHIN
          // the ceiling, never a way to exceed it (a global exec grant cannot
          // authorize a read-only principal). When the runtime wires a ceiling
          // resolver it is consulted LIVE (re-evaluated from the principal's
          // CURRENT scopes at dispatch time, not cached at mission start).
          const ceiling = this.#opts.localOpCeilingForPrincipal
            ? this.#opts.localOpCeilingForPrincipal(oiPrincipalId ?? "")
            : undefined;
          oiDispatchGate = createDispatchGate(this.#opts.grants, {
            principalId: oiPrincipalId,
            localOps,
            ceilingLocalOps: ceiling,
            // P0-3 (Phase 5E): the principal's REMOTE ceiling, re-evaluated LIVE
            // from the existing roles/scopes when the runtime wires a resolver.
            remoteCeilingForPrincipal: this.#opts.remoteCeilingForPrincipal,
          });
        }

        // TR-F01/TR-05 (Phase 5): build the shared EXECUTION CONTEXT — the
        // COMMON CONTROL BOUNDARY between the Cognitive Loop, the Execution
        // Adapter, the guarded dispatch and the transport. Its authorize()
        // consults the live dispatch gate (principal + grants + local-op policy)
        // on the ACTUAL target. The SAME authorize() is wired into the gateway
        // as the live dispatch authorizer so a FALLBACK dispatch is RECHECKED,
        // NOT defaulted to the gateway's own authority.
        const gateForContext = oiDispatchGate ?? {
          check: (): boolean => false,
          revalidate: (): { authorized: boolean; reason?: string } => ({ authorized: false, reason: "grants store not wired" }),
        };
        oiExecutionContext = createExecutionContext({
          principalId: oiPrincipalId,
          // B002-F01-R (REV-B-002-07): the ExecutionContext carries the
          // BOUND run identity (one identity across mission / runtime /
          // loop / dispatch); absent binding => the session id stands.
          runId: oiBoundIdentity?.runId ?? sessionId,
          // P1 (Phase 5D): the SINGLE absolute deadline (computed once before
          // the OI block). The cognitive loop and the transport timeout derive
          // from this same value — no divergent clocks.
          deadlineAt: oiRunDeadline,
          // NOTE: effOpts is declared LATER (after this OI block); use the
          // ORIGINAL opts.signal here (the derived combinedSignal is wired into
          // the adapter/loop separately). The execution context's cancellation
          // check honours opts.signal; the loop passes its own derived signal.
          signal: opts.signal,
          // P12 EXPERIMENTAL seam (opt-in, disabled by default): when an
          // experimentalSemanticsResolver is wired (controlled variant replay
          // only), its result is preferred when truthy; otherwise the trusted
          // production registry governs. Production behaviour is UNCHANGED when
          // the option is absent.
          semanticsFor: (n) => this.#opts.experimentalSemanticsResolver?.(n)
            // P14-R01 (opt-in): the P14 trusted-semantics layer feeds the
            // SAME trusted hook the kernel matrix consults (AUTH-F04: the
            // retry matrix uses trustedSemantics, never plan-supplied
            // values). The P14 OperationSemantics (registry/device metadata)
            // maps to the runtime ActionSemantics vocabulary. ABSENT => the
            // production registry governs UNCHANGED.
            ?? (() => {
                const s = this.#opts.experimentalP14?.recovery?.semanticsFor?.(n);
                if (!s) return undefined;
                return s.readOnly ? "read_only" : s.idempotent ? "idempotent" : "non_idempotent";
              })()
            ?? semanticsForTool(n, this.#buildRegistry().deviceToolNames),
          // Capability identity: canonicalise the operation so the per-effect
          // binding check and the preflight agree on the SAME authorization.
          // EXEC-F03 (Phase 5D): LIVE ceiling re-evaluation. The gate's
          // static ceiling is the compile-time snapshot; we ALSO re-check the
          // principal's CURRENT scope ceiling on every authorize() call, so a
          // scope change (device downgraded/revoked) is honoured at dispatch
          // time, not only at mission start.
          authorize: (target) => {
            // P0-2 (Phase 5E): when the dispatch carries an explicit CAPABILITY
            // (a device-offered tool over the generic "tool.invoke" protocol
            // method), the authorization binds the CAPABILITY, not the protocol
            // method. A "tool.invoke" grant must NEVER authorize an arbitrary
            // device tool. Local elementary ops carry no capability, so the
            // canonical operation is used.
            const effective = target.capability ?? canonicalLocalOp(target.operation);
            if (target.deviceId === "local") {
              // LOCAL: full ceiling + grants check (the gate).
              if (this.#opts.localOpCeilingForPrincipal) {
                const canon = canonicalLocalOp(target.operation);
                const liveCeiling = this.#opts.localOpCeilingForPrincipal(oiPrincipalId ?? "");
                // Phase 5F fix: an EMPTY ceiling means NO privileges (deny all),
                // not "skip the ceiling check". A principal with no recognized
                // scopes gets an empty ceiling -> every local op is denied.
                if (!liveCeiling.includes(canon)) {
                  return { authorized: false, reason: "local operation '" + canon + "' exceeds the principal '" + (oiPrincipalId ?? "") + "' policy ceiling (EXEC-F03 live re-eval)" };
                }
              }
              return gateForContext.revalidate(target.deviceId, effective);
            }
            // REMOTE (P0-2/P0-3, Phase 5F fix): the transport-level per-op
            // check enforces BOTH the ceiling AND the live grant. A raw remote
            // operation (exec, fs.write, etc.) that does NOT go through the
            // ToolBroker must still have a live grant. The ceiling is the
            // scope boundary; the grant is the actual permission. Both must
            // agree. The ToolBroker ASK path is preserved: when a tool has no
            // grant, the broker's approval flow is the authorization mechanism
            // (the broker invokes with its own ctx, not through this gate).
            if (this.#opts.remoteCeilingForPrincipal) {
              const ceiling = this.#opts.remoteCeilingForPrincipal(oiPrincipalId ?? "");
              const allowed = ceiling.includes("*") || ceiling.includes(effective);
              if (!allowed) {
                return { authorized: false, reason: "remote capability '" + effective + "' exceeds the principal '" + (oiPrincipalId ?? "") + "' policy ceiling (P0-3)" };
              }
            }
            // Live grant check: a raw remote elementary op (exec, fs.write,
            // fs.read on a remote device) must have an explicit grant. The
            // ToolBroker's grant/trust/approval flow is the authorization for
            // OFFERED tools; elementary ops on remote devices need their own
            // grant (AUTH-REGRESSION-01: restore live grants for raw remote).
            return gateForContext.revalidate(target.deviceId, effective);
          },
          resolveElementaryOps: (n, a) => this.#resolveElementaryOps(n, a),
          // Phase 5H (five-fold separation): scope eligibility is checked
          // INDEPENDENT of standing grants. The ToolBroker uses this at approval
          // time to revalidate the ceiling WITHOUT consulting grants (which would
          // reject an approval meant to CREATE a grant). Local: the principal's
          // local-op ceiling. Remote: the principal's remote ceiling.
          scopeEligibilityFor: (deviceId, capability) => {
            const canon = canonicalLocalOp(capability);
            if (deviceId === "local") {
              if (!this.#opts.localOpCeilingForPrincipal) return { eligible: true };
              const liveCeiling = this.#opts.localOpCeilingForPrincipal(oiPrincipalId ?? "");
              return liveCeiling.includes(canon)
                ? { eligible: true }
                : { eligible: false, reason: "local op '" + canon + "' exceeds principal ceiling" };
            }
            if (!this.#opts.remoteCeilingForPrincipal) return { eligible: true };
            const ceiling = this.#opts.remoteCeilingForPrincipal(oiPrincipalId ?? "");
            return (ceiling.includes("*") || ceiling.includes(canon))
              ? { eligible: true }
              : { eligible: false, reason: "remote capability '" + canon + "' exceeds principal ceiling" };
          },
        });

      } catch (oiErr) {
        // ACTIVE-09: no automatic fallback to legacy.
        // Any failure in the OI path is fatal (fail-closed).
        try { this.#opts.broadcast?.("oi.authoritative", { sessionId, mode: contextMode, diagnostic: "OI path threw: " + String(oiErr), ok: false, compileCompleted: false }); } catch { /* isolated */ }
        throw oiErr;
      }
    } else if (contextMode !== "legacy") {
      // Shadow mode: parallel OI compile, diagnostic only, legacy authoritative.
      try {
        const { buildShadowSnapshot, runShadow } = await import("./core/shadow.ts");
        // F02: single atomic acquisition — no double-read race.
        const snapshot = buildShadowSnapshot({
          sessions: this.#opts.sessions,
          sessionId,
          memory: this.#opts.memory,
          grants: this.#opts.grants,
          devices: this.#opts.devices,
          host: this.#opts.host,
          memoryQuery: message,
          // D-RG02 hardening: the governed flag rides the invocation's
          // OWN resolved context here TOO (a governed shadow-mode
          // invocation acquires NOTHING; the legacy site is unchanged).
          governed: opts.governedContext === true,
        });
        oiShadowResult = await runShadow({ snapshot });
        // S02: broadcast errors must NEVER interrupt the legacy path.
        try {
          for (const d of oiShadowResult.diagnostics) {
            this.#opts.broadcast?.("oi.shadow", { sessionId, mode: contextMode, diagnostic: d, compiled: oiShadowResult.compiled, oiTokens: oiShadowResult.oiTokens, latencyMs: oiShadowResult.latencyMs, authorityAvailable: oiShadowResult.authorityAvailable });
          }
        } catch { /* S02: broadcast failure isolated */ }
      } catch (shadowErr) {
        // Shadow failure must NEVER affect the legacy path.
        try { this.#opts.broadcast?.("oi.shadow", { sessionId, mode: contextMode, diagnostic: "shadow compile threw: " + String(shadowErr), compiled: false, oiTokens: 0, latencyMs: 0 }); } catch { /* isolated */ }
      }
    }
    // --- end OI A-004 step 04 block ---

    // Messages assembly: OI mode uses authoritative context (role-preserving),
    // legacy/shadow use the original concatenation.
    // F03 (ACTIVE-F03): liveMessages is the SINGLE canonical mutable working
    // array for the tool loop. The wire payload (sent to the provider) is
    // derived from it (provenance stripped) on every revalidation. This keeps
    // the validated payload and the sent payload in sync across turns.
    let messages: any[];
    let oiRequestState: import("./core/authoritative-context.ts").OiRequestState | undefined;
    if (contextMode === "oi" && oiAuthoritativeResult?.ok && oiAuthoritativeResult.request) {
      // F03: liveMessages preserves provenance for re-validation during the
      // tool loop. The wire payload (sent to the provider) strips provenance.
      const oiState = oiAuthoritativeResult.request;
      oiRequestState = {
        request: oiState,
        liveMessages: oiState.messages.map((m) => ({ ...m })),
        deployment: oiState.deployment,
        budget: oiState.budget,
        // F01 (ACTIVE-F01): the SINGLE accounting adapter that governed counting
        // in buildAuthoritativeContext. The revalidation path MUST use the SAME
        // instance (not a separate heuristic tokenizer), so the counted value and
        // the declared accuracy can never diverge ("due meccanismi indipendenti").
        tokenizer: { estimate: (text: string) => oiState.accountingAdapter.estimate(text) },
      };
      // messages IS the canonical working array in OI mode. The wire payload
      // (provenance stripped) is derived from it via revalidateOiPayload().
      messages = oiRequestState.liveMessages;
      // ALPHA-GOV-P1R-01 (P1-R02, SEAM): the perimeter representation rides
      // the SAME non-privileged USER-role pattern as the replan-observation
      // and continuation-state injections (LOOP-F06: it INFORMS planning,
      // it never instructs, and it never fabricates a tool_call). It is
      // pushed ONCE, before the FIRST inference, so the model knows the
      // authorized alternatives BEFORE planning. Seam ABSENT => the baseline
      // wire is byte-identical. (The legacy/shadow assembly is a frozen
      // concatenation and is UNCHANGED; the dispatch-time perimeter — the
      // enforcement point — is identical on both paths.)
      if (perimeterRepresentation) {
        oiRequestState.liveMessages.push({ role: "user", content: "[perimeter-representation] " + JSON.stringify(perimeterRepresentation) });
      }
    } else {
      // Legacy or shadow: original concatenation behavior.
      messages = [
        { role: "system", content: CHAT_SYSTEM + "\n\n" + environment + contextBlock },
        ...history,
      ];
    }

    // Unlimited by default: the model decides when it is finished.
    // Guards: 30-min wall-clock deadline and a death-loop detector (same call 4x).
    // dsh-style per-turn system reminder keeps it pushing until done or clearly blocked.
    const maxTurns = this.#opts.maxTurns ?? (Number.POSITIVE_INFINITY as number);
    // P1 (Phase 5D): the SINGLE absolute deadline (oiRunDeadline, computed once
    // before the OI block). The OI execution context, the cognitive loop and
    // the transport timeout all derive from this one value (no divergent clocks).
    const deadline = oiRunDeadline;
    const callCounts = new Map<string, number>();
    let stopReason = "";
    const REMINDER = `<system-reminder>You are mid-task. Keep calling tools until the task is complete — do not stop, summarize early, or offer to continue unless genuinely blocked. If blocked, state exactly what blocks you and what remains.</system-reminder>`;
    let remIdx = -1;
    const steps: ChatToolStep[] = [];
    let text = "";
    let thinkAll = "";
    let live = "";
    let liveMark = 0;
    const aborted = () => opts.signal?.aborted === true;
    this.beginRun(sessionId, opts.signal ?? new AbortController().signal);
    const selfAbort = this.#runAbort.get(sessionId);
    const combinedSignal = opts.signal && selfAbort ? AbortSignal.any([opts.signal, selfAbort.signal]) : (opts.signal ?? selfAbort?.signal);
    const effOpts = combinedSignal ? { ...opts, signal: combinedSignal } : opts;
    const effAbort = () => effOpts.signal?.aborted === true;

    // F03 (ACTIVE-F03): revalidation function for the OI path.
    // Called before EVERY inference to ensure the payload still fits the
    // deployment budget after tool results, steering, reminders, etc.
    // Returns the wire payload (provenance stripped) or throws on failure.
    const revalidateOiPayload = (): any[] => {
      if (!oiRequestState) {
        // Legacy/shadow: return messages as-is (no revalidation needed).
        return messages;
      }
      // F03: rebuild wire payload from liveMessages (which may have been
      // mutated with tool results, steering, reminders during the loop).
      // The wire payload MUST preserve tool_calls and tool_call_id so that
      // multi-turn tool use works. Only provenance is stripped.
      const wire = oiRequestState.liveMessages.map((m) => {
        const out: any = { role: m.role, content: m.content };
        if ((m as any).tool_calls) out.tool_calls = (m as any).tool_calls;
        if ((m as any).tool_call_id) out.tool_call_id = (m as any).tool_call_id;
        return out;
      });
      // F03 (ACTIVE-F03): validate the ACTUAL WIRE payload (what the provider
      // receives), NOT the internal liveMessages representation. Provenance is
      // stripped from the wire and is NOT counted here: the validator would
      // otherwise over-approximate by counting metadata the provider never sees.
      // Any prudential margin is accounted for explicitly below, not by counting
      // non-wire bytes.
      const validation = validateCompleteRequest(
        wire as any,
        toolDefs,
        oiRequestState.deployment,
        oiRequestState.budget,
        oiRequestState.tokenizer,
      );
      if (!validation.valid) {
        throw new Error(
          "OI payload revalidation failed (fail-closed, no fallback): " +
          "input=" + validation.inputTokens + "tok, reserve=" + validation.outputReserve + "tok, " +
          "window=" + validation.contextWindow + "tok, overflow=" + validation.overflow + "tok. " +
          validation.recommendation
        );
      }
      return wire;
    };

    // Step 05 Phase 3: in OI mode the A-002 Cognitive Loop is the SOLE owner of
    // execution transitions (PLAN->ACT->OBSERVE->DECIDE). The legacy/shadow turn
    // loop below is explicitly EXEMPT from this mandate (step_05 scope: "connect
    // the loop in OI mode"); it keeps its existing behavior.
    if (contextMode === "oi" && oiRequestState) {
      // LOOP-F04 (Phase 5): try/catch guarantees that an exception inside the
      // cognitive loop STILL finalizes — the terminal reason is persisted (not
      // an empty reply) and the run is cleaned up (endRun), so the session is
      // never left permanently busy. Mirrors the legacy path's structure.
      try {
        // REV-A-005-PROVIDER-ACCOUNTING-02: bind the provider tokenizer to the
        // SAME deployment identity this run resolves (providerId + baseUrl +
        // modelId). Identity is part of the tokenizer's bounded cache key, so
        // a deployment change can never reuse stale limit evidence.
        const oiRunModelId = effOpts.model ?? effectiveModelId;
        let oiTokenizer: import("./core/provider-tokenizer.ts").ProviderTokenizer | undefined;
        if (this.#opts.providerTokenizerFactory) {
          try {
            oiTokenizer = this.#opts.providerTokenizerFactory({
              providerId: effectiveProviderId,
              baseUrl: effectiveBaseUrl,
              modelId: oiRunModelId,
            });
          } catch (tokErr) {
            try { this.#opts.broadcast?.("oi.provider_tokenizer", { sessionId, status: "factory_error", diagnostic: String(tokErr) }); } catch { /* isolated */ }
          }
        }
        // W01: inject the recovered observations + the resolved-effects
        // history + the remaining-work units as PLANNER DATA (the planner
        // may PROPOSE the next step but is NEVER the authority — the
        // durable journal + checkpoint remain the authority, §6.3).
        if (continuationSeed && oiRequestState) {
          const seedData = {
            missionId: continuationSeed.missionId,
            resumeEpoch: continuationSeed.resumeEpoch,
            cumulativeProgress: { turnCount: continuationSeed.seedTurnCount, turnsCompleted: continuationSeed.seedTurnsCompleted },
            recoveredObservations: continuationSeed.recoveredObservations.map((o) => ({ ref: o.ref, contentHash: o.contentHash, ...(o.content !== undefined ? { content: String(o.content).slice(0, 300) } : {}) })),
            resolvedEffects: continuationSeed.resolvedEffects.slice(-25),
            remainingWorkUnits: continuationSeed.workUnits,
          };
          oiRequestState.liveMessages.push({ role: "user", content: "[continuation-state] DURABLE RECOVERED DATA (informs planning; the journal + checkpoint remain the authority): " + JSON.stringify(seedData).slice(0, 6000) });
        }
        let stepNo = 0; // B002-W06: raw onStep tally (incl. guard interrupts)
        // B002-R06 (REV-B-002-05): REAL cognitive-turn accounting is derived
        // from the ACTUAL loop state machine, NOT from a raw callback tally:
        // a cognitive turn completes at a DECIDE transition, and only a
        // DECIDE step WITHOUT a guard advances the counters. Guard-interrupted
        // steps and non-DECIDE phase ticks never advance progress. The kernel
        // additionally derives remainingWork from the journal's unsettled
        // dispatch records (checkpointCognitive) — the runtime never asserts
        // remaining work itself.
        // W01 (REV-B-003-04): the turn counters are SEEDED from the durable
        // checkpoint (ContinuationSeed.seedTurnCount/seedTurnsCompleted) —
        // monotonic across restarts, the loop NEVER restarts at zero.
        // Without a continuation seed: 0 (the unchanged fresh-run behaviour).
        let realTurns = continuationSeed ? continuationSeed.seedTurnCount : 0;
        let completedTurns = continuationSeed ? continuationSeed.seedTurnsCompleted : 0;
        const loopResult = await this.#runOiCognitiveLoop(sessionId, oiRequestState, toolDefs, {
          maxTurns, deadline, callCounts, steps, combinedSignal: effOpts.signal,
          providerTokenizer: oiTokenizer,
          // ACCOUNTING-BC01 (REV-G-001-103 §1): the loop re-prepasses the
          // units of every CHANGED payload (tool results, steering,
          // reminders, replan observations) so the AUTHORITATIVE count is
          // applied to every subsequent request of the agent loop.
          accountingPrepass: oiAccountingSeam,
          // B002-R03: the durable hook is passed INTO the cognitive loop so
          // the planner/observer consume the durable boundary (not a private
          // wall-clock comparison). B002-F01-R: the PER-INVOCATION hook.
          durableHook,
          // C-F01 (REV-C-001-07): the PER-INFERENCE Presence reservation
          // seam is passed INTO the cognitive loop — EVERY REAL provider
          // inference runs behind its OWN verified reservation (the SAME
          // runMissionInference machinery at the correct granularity).
          inferenceReservation: opts.inferenceReservation,
          // D-RG03: the TOOL-LESS flag rides the invocation's OWN wiring
          // INTO the loop (the dispatch-time boundary reads it THERE).
          toolless: opts.toolless === true,
          // P15-A: the PER-INVOCATION governed flag rides the invocation's
          // OWN wiring INTO the loop (the memory subject resolution reads
          // it THERE — TEST-ONLY channel seam).
          governedContext: opts.governedContext === true,
          // B002-F01-R (REV-B-002-07): the BOUND mission identity is
          // threaded into the loop context (one identity, observable).
          boundMissionId: oiBoundIdentity?.missionId,
          // P0-1 (Phase 5): the PER-INVOCATION ExecutionContext is passed
          // EXPLICITLY (no global mutable state). The adapter's #guardedCall
          // rechecks the live authority on the ACTUAL target before EACH
          // elementary dispatch; the gateway fallback recheck consults it too.
          executionContext: oiExecutionContext,
          // AUTH-F01 (Phase 5): the live dispatch gate built from the grants
          // store + the explicit local-op policy + the authenticated principal.
          dispatchGate: oiDispatchGate ?? {
            check: () => false,
            revalidate: () => ({ authorized: false, reason: "grants store not wired" }),
          },
          baseUrl: effectiveBaseUrl, apiKey: effectiveApiKey,
          model: effOpts.model ?? effectiveModelId, effort: (effOpts.effort ?? resolved.effort) as Effort | undefined,
          onStep: (r) => {
            this.#opts.broadcast?.("chat.oi.step", { sessionId, state: r.state, action: r.action, guard: r.guard, error: r.error?.message });
            // B002-W06 (REV-B-002-03): persist a durable COGNITIVE checkpoint
            // at a REAL turn boundary. B002-R06 (REV-B-002-04): the counters
            // are derived from the ACTUAL LoopStepResult, not a raw callback
            // tally — a guard-interrupted step does not advance them.
            stepNo++;
            if (r.state === "DECIDE" && !r.guard) { realTurns++; completedTurns++; }
            // B002-R06 (REV-B-002-05): the ACTUAL observation of the step is
            // transmitted to the checkpoint as a durable reference — every
            // LoopStepResult carrying an observation becomes a
            // CheckpointReference { ref, contentHash } (the SAME stable hash
            // the write-ahead intent uses, so a recorded ref can be recomputed
            // and compared after a restart).
            // B002-F04 (REV-B-002-06): the observation ref is RECOVERABLE —
            // the referenced CONTENT is persisted WITH the ref and the
            // integrity hash is computed over the STORED content, so after a
            // journal reopen the ref resolves and the hash RECOMPUTES and
            // compares (hash == content, never hash != content).
            const obsContent = r.observation !== undefined
              ? (typeof r.observation === "string" ? r.observation : JSON.stringify(r.observation))
              : undefined;
            // W01: with a continuation seed the observation refs carry the
            // resumed epoch (unique across restarts — checkpoint reference
            // integrity), and the checkpoint CARRIES the work-unit lineage
            // (W05: the gate claims a workUnitId from this lineage).
            const obsRefPrefix = continuationSeed ? "loop:observation:epoch" + continuationSeed.resumeEpoch + ":" : "loop:observation:";
            const obsRefs = obsContent !== undefined
              ? [{ ref: obsRefPrefix + r.state + ":" + stepNo, contentHash: stableHash(obsContent), content: obsContent }]
              : undefined;
            try {
              durableHook?.checkpointCognitive?.({
                turnCount: realTurns,
                turnsCompleted: completedTurns,
                ...(obsRefs ? { observations: obsRefs } : {}),
                ...(continuationSeed && continuationSeed.workUnits.length > 0 ? { workUnits: continuationSeed.workUnits } : {}),
              });
            } catch (cpErr) {
              // B002-F04 (REV-B-002-06): a checkpoint persistence failure
              // is NEVER silent: it is broadcast as an observable diagnostic
              // AND PROPAGATED — the run terminates STRUCTURALLY
              // (fail-closed: a lost durable progress record must never
              // masquerade as a healthy checkpointed run).
              try { this.#opts.broadcast?.("oi.checkpoint_failed", { sessionId, state: r.state, step: stepNo, error: String(cpErr) }); } catch { /* isolated */ }
              throw cpErr;
            }
          },
          onStream: (tok, reasoning, turn) => {
            if (reasoning) thinkAll += tok; else live += tok;
            this.#opts.broadcast?.("chat.stream", { sessionId, turn, tok: tok || undefined, reasoning: reasoning ? true : undefined });
          },
        });
        text = loopResult.text;
        stopReason = loopResult.stopReason;
        thinkAll = loopResult.thinkAll;
      } catch (oiLoopErr) {
        // LOOP-F04: persist the TERMINAL REASON, not an empty reply.
        // FINAL-F02 (REV-A-005 final acceptance): an EXTERNAL abort must
        // surface the SAME explicit terminal reason that is persisted —
        // "user-abort" on the returned result, not a bare "error".
        const externallyAborted = effOpts.signal?.aborted === true;
        if (process.env.OI_P1BC_DEBUG) { try { process.stderr.write("[OI-LOOP-ERR] " + String((oiLoopErr as Error)?.message ?? oiLoopErr) + "\n"); } catch {} }
        text = "error: " + String(oiLoopErr);
        stopReason = externallyAborted ? "user-abort" : "error";
        try { this.#opts.broadcast?.("chat.oi.error", { sessionId, error: String(oiLoopErr) }); } catch { /* isolated */ }
      }
      // LOOP-F04 (Phase 5): SHARED finalization — identical for success and
      // failure. The assistant response (or terminal reason) is persisted, the
      // final state + tool steps are recorded, and the run is cleaned up.
      return this.#finalizeRun(sessionId, this.#opts.sessions.get(sessionId)?.entries.length ?? 0, { text, steps, thinkAll, stopReason, aborted: effOpts.signal?.aborted === true, durableHook });
    }

    try {
      for (let turn = 0; turn < maxTurns; turn++) {
        if (effAbort()) { stopReason = "user-abort"; break; }
        const steered = this.takeSteer(sessionId);
        if (steered.length) {
          for (const sm of steered) {
            const se = this.#opts.sessions.append(sessionId, { ts: Date.now(), from: "agent", kind: "chat", data: { role: "user", text: sm } });
            this.#opts.broadcast?.("chat.message", { sessionId, entry: se });
          }
          const latest = steered[steered.length - 1];
          messages.push({ role: "user", content: "[steer] " + latest });
        }
        if (turn > 0) {
          if (Date.now() > deadline) { stopReason = "wall-clock"; break; }
          if (remIdx >= 0) (messages[remIdx] as any).content = REMINDER;
          else { messages.push({ role: "user", content: REMINDER }); remIdx = messages.length - 1; }
        }
        let out: any;
        liveMark = live.length;
        try {
          // F03 (ACTIVE-F03): revalidate the payload before EVERY inference.
          // The OI path re-checks the budget after tool results, steering,
          // reminders, etc. Legacy/shadow skip revalidation (return messages
          // as-is). The wire payload strips provenance for the provider.
          const wirePayload = revalidateOiPayload();
          // P12 V2/V3 RUNTIME INTEGRATION (opt-in): the experimental context
          // compactor is applied to the payload SENT to the provider. The
          // governance check (revalidateOiPayload above) has ALREADY validated
          // the ACTUAL wire — the compacted representation is NEVER the
          // governance input. ABSENT (V0/V1/default) => the provider receives
          // the validated wire + the full catalog unchanged.
          const experimentalCompactor = this.#opts.experimentalContextCompactor;
          const capabilitySelector = this.#opts.experimentalCapabilitySelector;
          // P14-R01 (opt-in): the generalized AVAILABILITY seam (R05 device
          // states) is applied to the catalog SENT to the provider AFTER
          // governance validated the ACTUAL wire — presentation-only, never
          // the governance input, never a runtime check (AUTH-06 rechecks at
          // dispatch time). ABSENT => the P13 selector (or the full catalog)
          // stands UNCHANGED (frozen baseline).
          const p14Availability = this.#opts.experimentalP14?.availability;
          const capabilityCatalog = p14Availability
            ? selectCapabilitiesGeneralized({
                toolDefs,
                authority: acquireAuthority({ grants: this.#opts.grants }),
                visibilityPerimeter: p14Availability.visibilityPerimeter ?? this.#capabilityVisibilityPerimeter(),
                deviceStatus: p14Availability.deviceStatus,
                revokedGrants: p14Availability.revokedGrants,
              }).toolDefs
            : capabilitySelector
              ? capabilitySelector({ toolDefs, authority: acquireAuthority({ grants: this.#opts.grants }), visibilityPerimeter: this.#capabilityVisibilityPerimeter() }).toolDefs
              : toolDefs;
          const sentMessages = experimentalCompactor ? experimentalCompactor.compactHistory(wirePayload) : wirePayload;
          const sentTools = experimentalCompactor ? experimentalCompactor.compactCatalog(capabilityCatalog) : capabilityCatalog;
          // F03: enforce generation limit via max_tokens in the request.
          const maxTokens = oiRequestState?.budget.outputReserve;
          out = await chatOnceStream({
            baseUrl: effectiveBaseUrl, apiKey: effectiveApiKey,
            model: effOpts.model ?? effectiveModelId,
            effort: effOpts.effort ?? resolved.effort,
            messages: sentMessages, tools: sentTools,
            ...(maxTokens !== undefined ? { extra: { max_tokens: maxTokens } } : {}),
            ...(effOpts.signal ? { signal: effOpts.signal } : {}),
          }, (tok, reasoning) => {
            if (reasoning) thinkAll += tok; else live += tok;
            this.#opts.broadcast?.("chat.stream", { sessionId, turn, tok: tok || undefined, reasoning: reasoning ? true : undefined });
          });
        } catch (err) {
          if (effAbort()) { text = text || live.slice(liveMark).trim(); stopReason = "user-abort"; break; }
          throw err;
        }
        const msg = out?.choices?.[0]?.message ?? {};
        if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
          messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: msg.tool_calls });
          for (const tc of msg.tool_calls) {
            const name = String(tc.function?.name);
            let args: any = {};
            try { args = JSON.parse(tc.function?.arguments ?? "{}"); } catch { /* bad args -> {} */ }
            this.#opts.broadcast?.("chat.tool", { sessionId, turn, tool: name, status: "running", args });
            // Step 05 Phase 2: delegate tool dispatch to the shared ExecutionAdapter.
            // The adapter reproduces the legacy dispatch chain EXACTLY (behavior-
            // preserving) and returns trusted capability semantics for the loop.
            // D-W03 (pre-build arbitration): the Ordis cognitive-path tools
            // execute RUNTIME-side (host-derived principal, runtime-derived
            // idempotency key) — they never traverse the device dispatch chain.
            // Opt-OFF / surface absent => the handler refuses fail-closed.
            // D-W03-R (P0): the bound mission id is passed when a durable
            // binding exists (defense in depth — the gateway wires NO
            // runtime-level hook in legacy mode, so the legacy conversation
            // keeps the unchanged path; a bound mission would still require
            // the calling-mission authority proof).
            const ordisToolRes = isOrdisToolName(name) ? await this.#runOrdisTool(name, args, opts.principalId, oiBoundIdentity?.missionId) : null;
            const toolResult: { content: unknown; isError: boolean } = ordisToolRes !== null
              ? { content: ordisToolRes.outcome.content, isError: ordisToolRes.outcome.status === "failure" }
              // P15-A: the PER-INVOCATION governed flag rides INTO the
              // memory subject resolution (the invocation's OWN flag — never
              // a shared mutable field; concurrent invocations stay
              // isolated). ABSENT seam or non-governed => baseline VERBATIM.
              : await this.#getAdapter(deviceToolNames).execute(name, args, tc.id, undefined, undefined, undefined, { governedContext: opts.governedContext === true, governedMemorySubject: opts.governedMemoryScope?.memorySubject, ...(this.#memSessionScoping ? { sessionId, memoryVisibilityScoping: true, principalId: opts.principalId } : {}) });
            // BC03 (REV-G-001-97 §2): ENTRY-LEVEL audit of EVERY tool
            // invocation in the ordinary conversation loop (observational
            // seam; ABSENT => baseline unchanged).
            // REV-G-001-107 P1: sessionId ADDITIVE provenance (in scope here).
            this.#opts.toolDispatchAudit?.({
              tool: name,
              device: "local",
              op: name,
              decision: toolResult.isError ? "denied" : "allowed",
              reason: toolResult.isError ? "tool_error_or_refusal" : undefined,
              sessionId,
            });
            const content: unknown = toolResult.content;
            const contentStr = typeof content === "string" ? content : JSON.stringify(content);
            this.#opts.broadcast?.("chat.tool", { sessionId, turn, tool: name, status: "done", args, result: contentStr.slice(0, 500) });
            // ALPHA-GOV-P1R-01 (P1-R04, SEAM): the AUTHORITATIVE outcome
            // fields ride the step (the LOOP-F01 structured outcome IS the
            // authoritative point — NEVER inferred from error text). Seam
            // ABSENT => the step is byte-identical to the baseline.
            steps.push(this.#recordStepOutcome({ tool: name, args, result: contentStr.slice(0, 500) }, ordisToolRes !== null ? ordisToolRes.outcome : (toolResult as { outcome?: { status?: string; effectState?: string } }).outcome));
            const sig = name + "|" + JSON.stringify(args ?? {});
            const n = (callCounts.get(sig) ?? 0) + 1; callCounts.set(sig, n);
            if (n === 3) messages.push({ role: "system", content: "[loop-guard] You have now called this same tool with the same arguments 3 times. This is a repeat: change your approach, try a different tool, or finish with what you have." } as any);
            messages.push({ tool_call_id: tc.id, role: "tool", content: contentStr.slice(0, 8000) });
            if (n >= 4) { stopReason = "death-loop"; break; }
          }
          continue;
        }
        text = String(msg.content ?? "").trim();
        break;
      }
      if (!text && steps.length && !effAbort()) {
        // stopped without a final answer (deadline / death-loop): wrap up instead of stopping cold.
        // F03 (ACTIVE-F03): the wrap-up inference is GATED through the same
        // revalidation path as every other OI inference. It must NOT bypass the
        // budget validation — a wrap-up that overflows the deployment must fail
        // closed, not silently send an over-budget payload.
        try {
          const clean = messages.filter((_m, i) => i !== remIdx);
          // Temporarily swap the canonical working array to the wrap-up payload
          // so revalidateOiPayload() validates the ACTUAL wrap-up messages.
          const savedMessages = messages;
          const wrapUpInput = [...clean, { role: "user", content: "Stop the tool loop. Summarize what you completed and exactly what remains to continue." }];
          if (oiRequestState) {
            oiRequestState.liveMessages = wrapUpInput as any;
            messages = oiRequestState.liveMessages;
          } else {
            messages = wrapUpInput;
          }
          const wireWrapValidated = revalidateOiPayload();
          // P12 V2/V3 RUNTIME INTEGRATION (opt-in): the wrap-up turn sends
          // the compacted history; governance validated the ACTUAL wire above.
          const wireWrap = this.#opts.experimentalContextCompactor
            ? this.#opts.experimentalContextCompactor.compactHistory(wireWrapValidated)
            : wireWrapValidated;
          const maxTokensWrap = oiRequestState?.budget.outputReserve;
          const wrap = await chatOnce({
            baseUrl: effectiveBaseUrl, apiKey: effectiveApiKey, model: effOpts.model ?? effectiveModelId, effort: "low",
            messages: wireWrap,
            ...(maxTokensWrap !== undefined ? { extra: { max_tokens: maxTokensWrap } } : {}),
          });
          text = String(wrap?.choices?.[0]?.message?.content ?? "").trim() || "(stopped early: " + (stopReason || "unknown") + ")";
          // Restore the canonical working array.
          if (oiRequestState) {
            messages = savedMessages;
            oiRequestState.liveMessages = savedMessages;
          }
        } catch { text = "(stopped early: " + (stopReason || "unknown") + ")"; }
      }
    } catch (err) {
      // model/loop failure mid-way: surface partial progress BUT never as a
      // completed application outcome (REV-G-001-100 §4 P1): the terminal
      // reason distinguishes an EXTERNAL abort from an inference/provider
      // failure, so downstream components can never read an error as a valid
      // assistant result.
      const extAbort = effAbort();
      text = text || "error: " + String(err);
      if (process.env.OI_P1BC_DEBUG) { try { process.stderr.write("[OI-OUTER-CATCH] " + String((err as Error)?.message ?? err) + "\n"); } catch {} }
      if (!extAbort) stopReason = "error";
      try { this.#opts.broadcast?.("chat.oi.error", { sessionId, error: String(err) }); } catch { /* isolated */ }
    }
    // LOOP-F04 (Phase 4): shared finalization (persist response, record final
    // state + tool steps, clean up the run) — identical for OI and legacy.
    return this.#finalizeRun(sessionId, s.entries.length, { text, steps, thinkAll, stopReason, aborted: effAbort() });
  }

  /**
   * LOOP-F04 (Phase 4): SHARED conversational finalization. Both the OI
   * Cognitive Loop path and the legacy/shadow turn loop end here, so the
   * assistant response is persisted (sessions.append), the final state and tool
   * steps are recorded, and the run is cleaned up (endRun) — even when the loop
   * threw or stopped early. This does NOT introduce a Tranche B Execution
   * Journal; it preserves the existing conversation exactly as the legacy path
   * did, but now the OI path benefits from it too (it previously returned early
   * and silently skipped persistence).
   */
  /**
   * ALPHA-GOV-P1R-01 (P1-R04, SEAM, reversible): record the AUTHORITATIVE
   * outcome fields on a tool step. The LOOP-F01 structured outcome (the
   * adapter's OWN classification at the dispatch boundary) IS the
   * authoritative point — the fields are NEVER inferred from error text.
   * Seam ABSENT => the step is returned byte-identical (baseline).
   */
  #recordStepOutcome<T extends { tool: string; args: unknown; result: string }>(
    base: T,
    outcome: { status?: string; effectState?: string } | undefined,
  ): T & { outcomeStatus?: "success" | "failure"; effectState?: "applied" | "not_applied" | "unknown" } {
    if (!this.#deterministicTerminal || !outcome) return base;
    const status = outcome.status === "success" ? "success" : outcome.status === "failure" ? "failure" : undefined;
    if (!status) return base;
    const eff = outcome.status === "failure"
      && (outcome.effectState === "applied" || outcome.effectState === "not_applied" || outcome.effectState === "unknown")
      ? outcome.effectState
      : undefined;
    return { ...base, outcomeStatus: status, ...(eff !== undefined ? { effectState: eff } : {}) };
  }

  /**
   * ALPHA-GOV-P1R-01 (P1-R04, SEAM) + P1-BC02/BC03: the DETERMINISTIC
   * terminal response. The ORDINARY SURFACE stays NATURAL: a VALID +
   * COHERENT model response is PRESERVED verbatim; ONLY when the response
   * is absent/unhelpful (the baseline placeholders or the raw error
   * diagnostic) is a natural confirmation/explanation derived from the
   * turn's AUTHORITATIVE effect outcomes (the LOOP-F01 structured
   * outcomes — NEVER inferred from error text): a refusal EXPLAINS the
   * limit; a partial success states what is completed + what is missing;
   * an uncertain effect COMMUNICATES the uncertainty; a provider/loop
   * failure returns a comprehensible message. The TECHNICAL states stay
   * SEPARATE: #finalizeRun persists the structured derivation record in
   * the session entry (structured history) and the terminalDerivationAudit
   * hook records it (audit). The five aspects stay SEPARATE: objective
   * outcome / individual op outcomes / stop motivation / uncertain effects
   * / result communicated to the user. The same effect sequence ALWAYS
   * produces the same terminal response.
   */
  #composeTerminalSummary(steps: ChatToolStep[], rawText: string, stopReason: string, aborted: boolean): string {
    const raw = typeof rawText === "string" ? rawText.trim() : "";
    // (1) A VALID + COHERENT model response is PRESERVED (the ordinary
    // surface stays NATURAL — the deterministic derivation NEVER REPLACES
    // it). The baseline technical placeholders and the raw error diagnostic
    // ("error: ...") are NOT model responses => derived.
    const isPlaceholder = raw.length === 0 || raw === "(empty reply)" || raw === "(stopped)" || raw.startsWith("(stopped early:");
    const isRawErrorDiagnostic = stopReason === "error" && raw.startsWith("error:");
    if (!isPlaceholder && !isRawErrorDiagnostic) return rawText;
    // (2) Derive the NATURAL text from the AUTHORITATIVE outcomes ONLY.
    const successes = steps.filter((s) => s.outcomeStatus === "success");
    const refusals = steps.filter((s) => s.outcomeStatus === "failure" && s.effectState === "not_applied");
    const uncertain = steps.filter((s) => s.outcomeStatus === "failure" && s.effectState === "unknown");
    const appliedFailures = steps.filter((s) => s.outcomeStatus === "failure" && s.effectState === "applied");
    const unrecorded = steps.filter((s) => s.outcomeStatus === undefined);
    const names = (list: ChatToolStep[]) => Array.from(new Set(list.map((s) => s.tool))).join(", ");
    const uncertainNote = uncertain.length
      ? "Non posso confermare se " + names(uncertain) + " abbia avuto effetto: l'effetto non è verificabile; per sicurezza l'operazione non viene ripetuta."
      : "";
    if (aborted) {
      const parts = ["Il turno è stato interrotto."];
      if (successes.length) parts.push("Le operazioni completate prima dell'interruzione restano disponibili.");
      if (uncertainNote) parts.push(uncertainNote);
      return parts.join(" ");
    }
    if (stopReason === "error") {
      // Provider/loop failure: a COMPREHENSIBLE message — the technical
      // detail stays in the structured record + the audit (NEVER here).
      const parts: string[] = [];
      parts.push(successes.length ? "Ho completato le operazioni supportate dalle autorizzazioni disponibili." : "Non sono riuscito a completare la richiesta.");
      parts.push("L'esecuzione si è interrotta con un errore.");
      if (uncertainNote) parts.push(uncertainNote);
      return parts.join(" ");
    }
    const parts: string[] = [];
    if (successes.length) {
      parts.push(successes.length === 1 ? "L'operazione richiesta è stata completata." : "Le " + String(successes.length) + " operazioni richieste sono state completate.");
    }
    if (refusals.length) {
      parts.push("Non sono riuscito a portare a termine: " + names(refusals) + " — queste operazioni si sono fermate prima di produrre qualsiasi effetto (stato autorevole: nessuna applicazione).");
    }
    if (appliedFailures.length) {
      parts.push("L'operazione " + names(appliedFailures) + " ha prodotto un effetto ma si è conclusa senza esito pieno.");
    }
    if (uncertainNote) parts.push(uncertainNote);
    if (unrecorded.length) {
      parts.push("Per " + names(unrecorded) + " non è disponibile un esito autorevole.");
    }
    if (!parts.length) {
      parts.push("Nessuna operazione è stata eseguita in questo turno.");
    }
    return parts.join(" ");
  }

  /**
   * P1-BC03: the STRUCTURED terminal derivation record — the TECHNICAL
   * states stay SEPARATE from the ordinary surface (the session entry +
   * the audit carry it). The FIVE stages stay DISTINCT per operation:
   * accepted / executed / effect observed / effect verified / (turn-level)
   * objective satisfied. They are derived from the AUTHORITATIVE LOOP-F01
   * outcomes + the B003/ExecutionAdapter evidence structures ONLY:
   *   - accepted: the dispatch was accepted into the loop (the step is
   *     recorded) — ALWAYS true for a recorded step;
   *   - executed: the transport ran — success => true; a VERIFIED
   *     pre-execution refusal (not_applied) => false; an uncertain effect
   *     => INDETERMINABLE (undefined — never claimed);
   *   - effectObserved: the effect was observed — success => true;
   *     not_applied => false; unknown => INDETERMINABLE;
   *   - effectVerified: ONLY when the verification provenance demonstrates
   *     it (the B003 verifier evidence — semanticLevel postcondition /
   *     correlation / ledger attestation). The ORDINARY turn path wires
   *     NO B003 verification => the stage stays INDETERMINABLE and the
   *     "device-verified" wording is NEVER claimed;
   *   - objectiveSatisfied (turn level): the loop's OWN terminal reason
   *     is "completed".
   */
  #buildTerminalDerivation(steps: ChatToolStep[], stopReason: string, aborted: boolean): { derivation: string; objectiveOutcome: string; stopMotivation: string; objectiveSatisfied: boolean; operations: Array<{ tool: string; accepted: boolean; executed: boolean | undefined; effectObserved: boolean | undefined; effectVerified: boolean | undefined; outcomeStatus: string | undefined; effectState: string | undefined }>; uncertainEffects: string[] } {
    const motive = stopReason || "completed";
    const objective = aborted ? "aborted" : motive === "error" ? "error" : motive === "completed" ? "completed" : "halted: " + motive;
    return {
      derivation: "deterministic-terminal-v2 (P1-BC02/BC03)",
      objectiveOutcome: objective,
      stopMotivation: motive,
      objectiveSatisfied: objective === "completed",
      operations: steps.map((s) => {
        const executed = s.outcomeStatus === "success" ? true : s.outcomeStatus === "failure" && s.effectState === "not_applied" ? false : undefined;
        const effectObserved = executed;
        // P1-BC03: the B003 verification provenance is NOT wired on the
        // ordinary turn path => the stage stays INDETERMINABLE (the
        // "device-verified" wording is NEVER claimed from a success
        // outcome alone).
        const effectVerified: boolean | undefined = undefined;
        return { tool: s.tool, accepted: true, executed, effectObserved, effectVerified, outcomeStatus: s.outcomeStatus, effectState: s.effectState };
      }),
      uncertainEffects: steps.filter((s) => s.outcomeStatus === "failure" && s.effectState === "unknown").map((s) => s.tool),
    };
  }

  #finalizeRun(
    sessionId: string,
    entryCount: number,
    opts: { text: string; steps: ChatToolStep[]; thinkAll: string; stopReason: string; aborted: boolean; durableHook?: DurableBoundaryHook },
  ): { text: string; entries: number; toolSteps?: ChatToolStep[]; stopReason: string; aborted: boolean } {
    const { text: rawText, steps, thinkAll, stopReason, aborted } = opts;
    let text = rawText;
    // ALPHA-GOV-P1R-01 (P1-R04, SEAM, reversible): the DETERMINISTIC terminal
    // response derived from the ENTIRE effect sequence of this turn. The
    // final error NEVER obscures previously completed+verified operations.
    // Seam ABSENT => the baseline terminal text (incl. the placeholder)
    // stands byte-identical.
    let terminalDerivation: { derivation: string; objectiveOutcome: string; stopMotivation: string; objectiveSatisfied: boolean; operations: Array<{ tool: string; accepted: boolean; executed: boolean | undefined; effectObserved: boolean | undefined; effectVerified: boolean | undefined; outcomeStatus: string | undefined; effectState: string | undefined }>; uncertainEffects: string[] } | undefined;
    if (this.#deterministicTerminal) {
      text = this.#composeTerminalSummary(steps, rawText, stopReason, aborted);
      // P1-BC02/BC03: the TECHNICAL derivation stays SEPARATE from the
      // ordinary surface — the structured record rides the session entry
      // (structured history) + the audit hook (audit). The audit NEVER
      // breaks the turn.
      terminalDerivation = this.#buildTerminalDerivation(steps, stopReason, aborted);
      try {
        this.#opts.terminalDerivationAudit?.({
          sessionId,
          derivation: terminalDerivation.derivation,
          objectiveOutcome: terminalDerivation.objectiveOutcome,
          stopMotivation: terminalDerivation.stopMotivation,
          operations: terminalDerivation.operations,
          uncertainEffects: terminalDerivation.uncertainEffects,
        });
      } catch { /* the derivation audit never breaks the turn */ }
    } else if (!text) {
      text = aborted ? "(stopped)" : "(empty reply)";
    }
    this.endRun(sessionId);
    // LOOP-F04 (Phase 5): persist the TERMINAL REASON (stopReason) in the session
    // entry, not just the text. An arrest (e.g. "multi-tool-budget", "death-loop",
    // "cancelled", "authorization", "budget", "wall-clock") must be recorded so
    // the session does not look like a clean completion.
    const asEntry = this.#opts.sessions.append(sessionId, { ts: Date.now(), from: "assistant", kind: "chat", data: { role: "assistant", text, ...(terminalDerivation !== undefined ? { outcome: terminalDerivation } : {}), stopReason: stopReason || undefined, tools: steps.length ? steps.map((x) => x.tool) : undefined, steps: steps.length ? steps.map((x) => ({ tool: x.tool, args: Object.fromEntries(Object.entries(x.args ?? {}).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 300) : v])) })) : undefined, reasoning: thinkAll ? thinkAll.slice(0, 6000) : undefined, files: steps.filter((x) => x.tool === "share_file" && typeof x.result === "string" && x.result.startsWith("{")).map((x) => { try { const r = JSON.parse(x.result); return r?.file ? r.file : null; } catch { return null; } }).filter(Boolean) as { path: string; name: string; kind: string; mime: string; size: number; url: string; title?: string }[] } });
    this.#opts.broadcast?.("chat.message", { sessionId, entry: asEntry });
    // FINAL-F02: the RETURNED result carries the SAME explicit terminal reason
    // that is persisted in the session entry — a cancelled mission is
    // distinguishable from an ordinary completion WITHOUT a separate query
    // (Tranche B orchestrators rely on this).
    // B002-W02/W05 (REV-B-002-03): terminal mission closure carrying the
    // ACTUAL stop reason. The kernel quarantines genuinely uncertain
    // dispatches BEFORE closing. B002-R05 (REV-B-002-04): an ordinary
    // terminal path must NEVER conceal a genuinely uncertain effect — the
    // kernel quarantine (writer + fold invariant) refuses the ordinary close
    // with a throw, which IS the structured refusal and propagates here. The
    // user-visible result stays persisted above; the refusal is surfaced as a
    // broadcast so the refusal is observable without replacing the reply.
    const terminalReason = "run:" + (stopReason || "completed");
    // B002-F01-R (REV-B-002-07): the PER-INVOCATION hook closes the
    // invocation's OWN mission (absent => the runtime-level hook stands).
    (opts.durableHook ?? this.#opts.durableHook)?.closeMission?.(terminalReason);
    return { text, entries: entryCount, toolSteps: steps.length ? steps : undefined, stopReason: stopReason || "completed", aborted };
  }

  // ==========================================================================
  // D-W03 (pre-build arbitration): the Ordis cognitive-path tool handler.
  // GOVERNANCE CONSTRAINT (verbatim intent): "The model proposes the
  // task; the runtime determines principal, binding, objective, authority
  // ceiling, deadline and reservation. NONE of these may be implicitly
  // conferred by the model."
  //   - The principal is HOST-DERIVED (the chat invocation's AUTH-F02
  //     identity) — ABSENT => the handler refuses FAIL CLOSED. Any
  //     governance-shaped field in the model's args (principal,
  //     accountingBinding, objectiveId, authorityCeiling, deadlineAt,
  //     reservation, idempotencyKey, agentId, ...) is IGNORED — it never
  //     reaches the supervision surface.
  //   - The idempotencyKey is RUNTIME-DERIVED: deterministic on
  //     (principal, task, optional model hint) — a retransmission of the
  //     SAME task REUSES the SAME admission (CF-D01); the model can never
  //     supply the key itself.
  //   - OBJECTIVE-BOUND delegation (D-W01-R): the tool handler NEVER
  //     supplies objectiveId / accountingBinding (fabrication is FORBIDDEN
  //     — the model NEVER confers budget or authority). The RUNTIME binds
  //     the operational objective HOST-SIDE inside OrdisIntegration
  //     (#hostObjectiveBinding through the EXISTING ObjectiveRuntime:
  //     ownership, aggregate accounting, envelope, mutative claim, PO-10,
  //     PO-11) and the delegation runs through the REAL governed admission
  //     with the funded binding; any condition that cannot be satisfied
  //     REFUSES BEFORE the provider (fail closed).
  // ==========================================================================
  // D-W03-R (P0): boundMissionId is the HOST-DERIVED per-invocation bound
  // mission identity (the OI loop's opts.boundMissionId). A MUTATIVE
  // ordis_delegate dispatched under a bound mission must PROVE the calling
  // mission's bounded authority (see the ords_delegate case); the
  // deterministic reads are UNAFFECTED (the dedicated scoped path stands).
  async #runOrdisTool(name: string, args: unknown, principalId: unknown, boundMissionId?: string): Promise<{ outcome: ActionOutcome; semantics: ActionSemantics }> {
    const a = (args !== null && typeof args === "object" ? args : {}) as Record<string, unknown>;
    const sem: ActionSemantics = name === "ordis_delegate" ? "non_idempotent" : "read_only";
    const ok = (content: unknown): { outcome: ActionOutcome; semantics: ActionSemantics } => ({
      outcome: { status: "success", content: typeof content === "string" ? content : JSON.stringify(content) },
      semantics: sem,
    });
    const refuse = (code: string, reason: string, effectState: "not_applied" | "unknown"): { outcome: ActionOutcome; semantics: ActionSemantics } => {
      const content = JSON.stringify({ ok: false, code, reason });
      return { outcome: { status: "failure", cause: code, effectState, content }, semantics: sem };
    };
    // GATE 1 — the supervision surface: PRESENT ONLY behind the D-001 opt-in
    // (the gateway resolves it from this.ordis). Absent => refuse fail closed
    // (the defs are not offered when OFF; a stray call still refuses).
    const surface = this.#opts.ordisSupervision?.() ?? null;
    if (!surface) {
      return refuse("d001_opt_in_off", "the D-001 opt-in is OFF — the ordis tools are NOT offered and NEVER execute (bit-identical baseline)", "not_applied");
    }
    // GATE 2 — the HOST-DERIVED principal (AUTH-F02). Absent => refuse fail
    // closed. The model NEVER confers a principal.
    const pid = typeof principalId === "string" ? principalId.trim() : "";
    if (!pid) {
      return refuse("principal_unavailable", "no host-derived principal (the auth/execution context is absent — fail closed; the model NEVER confers a principal)", "not_applied");
    }
    try {
      switch (name) {
        case "ordis_status": {
          const handle = typeof a.handle === "string" ? a.handle.trim() : "";
          if (!handle) return refuse("invalid_args", "ordis_status: handle (string) is required", "not_applied");
          return ok(await surface.status(handle, pid));
        }
        case "ordis_list":
          return ok(await surface.list(pid));
        case "ordis_getreference": {
          const handle = typeof a.handle === "string" ? a.handle.trim() : "";
          if (!handle) return refuse("invalid_args", "ordis_getreference: handle (string) is required", "not_applied");
          return ok(await surface.reference(handle, pid));
        }
        case "ordis_supervise": {
          const kind = typeof a.kind === "string" ? a.kind.trim() : "";
          const id = typeof a.id === "string" ? a.id.trim() : "";
          if (!kind || !id) return refuse("invalid_args", "ordis_supervise: kind (agent|mission|objective) + id (string) are required", "not_applied");
          return ok(await surface.supervise({ kind, id }, pid));
        }
        case "ordis_delegate": {
          const task = typeof a.task === "string" ? a.task.trim() : "";
          if (!task) return refuse("invalid_args", "ordis_delegate: task (string) is required", "not_applied");
          // RUNTIME-DERIVED idempotency key (the model NEVER supplies it):
          // deterministic on (host principal, task, optional hint). A
          // retransmission of the SAME task REUSES the SAME key (CF-D01:
          // the SAME admission, NO second launch); a DIFFERENT optional
          // hint disambiguates genuinely distinct delegations. A
          // model-supplied "idempotencyKey" arg is IGNORED (only the
          // optional "idempotencyHint" participates, HASHED into the key).
          const hint = typeof a.idempotencyHint === "string" ? a.idempotencyHint.trim() : "";
          const idempotencyKey = "d03-" + stableHash({ p: pid, t: task, h: hint });
          // D-W01-R: NO objectiveId / accountingBinding is supplied from
          // this seam (fabrication is FORBIDDEN — the model NEVER confers
          // budget or authority). The RUNTIME binds the operational
          // objective HOST-SIDE downstream (OrdisIntegration.
          // #hostObjectiveBinding through the EXISTING ObjectiveRuntime);
          // the REAL governed admission (S-B) decides.
          // D-W03-R (P0): MUTATIVE dispatch from INSIDE a governed
          // mission (a Minion re-delegating) must PROVE the calling
          // mission's bounded authority + durability BEFORE the re-
          // delegation: the DURABLE admission record of the bound
          // mission (existence + live in-flight state + NON-EMPTY
          // conserved ceiling) is the ONLY authority the re-delegation
          // may inherit — the new admission's ceiling SHRINKS to it
          // (shrink-only). A Minion can NEVER re-delegate with the
          // principal's authority instead of its own ceiling. Fail
          // closed: an absent proof seam, an unprovable calling mission
          // or an unverifiable result ALL REFUSE (structured code +
          // reason; effectState not_applied — the governed admission
          // NEVER started). The deterministic reads above are UNAFFECTED
          // (the dedicated scoped, non-admin path stands).
          const callingMissionId = typeof boundMissionId === "string" ? boundMissionId.trim() : "";
          let reDelegationConstraint: { callingMissionCeiling: readonly string[] } | undefined;
          if (callingMissionId) {
            const proofFn = surface.proveCallingMissionAuthority;
            if (typeof proofFn !== "function") {
              return refuse("d003_authority_proof_unavailable", "ordis_delegate: the calling-mission authority proof seam is ABSENT — a mutative re-delegation from a governed mission REFUSES fail closed (D-W03-R)", "not_applied");
            }
            const proof = proofFn.call(surface, callingMissionId) as { ok?: boolean; code?: string; reason?: string; value?: { authorityCeiling?: readonly string[] } } | undefined | null;
            if (!proof || proof.ok !== true || !proof.value || !Array.isArray(proof.value.authorityCeiling) || proof.value.authorityCeiling.length === 0) {
              const code = proof && typeof proof.code === "string" && proof.code.length > 0 ? proof.code : "d003_calling_mission_unproven";
              const reason = proof && typeof proof.reason === "string" && proof.reason.length > 0 ? proof.reason : "the proof seam returned no verifiable result";
              return refuse(code, "ordis_delegate: the calling mission's bounded authority could NOT be proven from durable state (" + reason + ") — REFUSE fail closed (D-W03-R)", "not_applied");
            }
            reDelegationConstraint = { callingMissionCeiling: proof.value.authorityCeiling };
          }
          const res = await surface.delegate(pid, { task, idempotencyKey }, reDelegationConstraint);
          if (res.ok) return ok({ ok: true, reference: res.reference, agentId: res.agentId });
          // A structured admission refusal is a PRE-LAUNCH decision (the
          // governed launch never started): effectState not_applied.
          return refuse(String(res.code ?? "delegate_refused"), String(res.reason ?? "the governed admission refused the delegation"), "not_applied");
        }
        default:
          return refuse("unknown_tool", "unknown ordis tool: " + name, "not_applied");
      }
    } catch (err) {
      // A thrown error leaves the effect state UNKNOWN (conservative — the
      // uncertain-effect guard blocks auto-replay).
      return refuse("tool_error", "tool error: " + String(err), "unknown");
    }
  }

  #steerBufs = new Map<string, string[]>();
  #queueBufs = new Map<string, string[]>();
  #activeRuns = new Map<string, number>();
  #runGen = new Map<string, number>();
  #runAbort = new Map<string, AbortController>();
  #procs = new Map<number, { child: import("node:child_process").ChildProcess; log: string }>();
  // Shared execution adapter (Step 05 Phase 2): single tool-dispatch implementation
  // used by the legacy/shadow path. The OI Cognitive Loop reuses the same adapter.
  #adapter: ExecutionAdapter | null = null;

  /** Lazily build the shared execution adapter, wiring the runtime callbacks and
   *  the per-call device-tool map. The adapter is the SINGLE tool-dispatch
   *  implementation (no duplication between legacy and OI paths). */
  #getAdapter(deviceToolNames: Map<string, DeviceToolRef>): ExecutionAdapter {
    if (this.#adapter) {
      // LOOP-F03: refresh the device-tool registry at dispatch time (the adapter
      // instance — and its process lifecycle state — is preserved).
      this.#adapter.refreshRegistry(deviceToolNames);
      return this.#adapter;
    }
    this.#adapter = new ExecutionAdapter({
      dispatchAudit: this.#opts.toolDispatchAudit,
      callDevice: this.#opts.callDevice,
      callTool: this.#opts.callTool,
      memory: this.#opts.memory,
      // P15-A (REV-G-001-53): governed memory tool authority (opt-in,
      // TEST-ONLY seam — the production gateway wires NO experimentalP14).
      // The seam is read LIVE at every invocation (a policy revoked between
      // turns is honoured); a non-governed invocation or an ABSENT seam =>
      // the resolver returns undefined => the adapter baseline stands
      // VERBATIM (byte-identical production behaviour).
      memorySubjectFor: (op, args, invocation) => {
        // P16-B (REV-G-001-55): a governed delegation launch carrying the
        // HOST-DERIVED delegated memory subject IMPOSES it (conversation-
        // scoped; the model NEVER supplies it). ABSENT carried subject =>
        // the P15-A channel-seam resolution stands VERBATIM (byte-
        // identical baseline).
        const delegated = resolveDelegatedMemorySubject(invocation?.governedContext === true, invocation?.governedMemorySubject);
        if (delegated !== undefined) return delegated;
        return resolveGovernedMemoryToolSubject(this.#opts.experimentalP14?.channel, op, invocation?.governedContext === true);
      },
      memoryToolAudit: (event) => { try { this.#opts.experimentalP14?.channel?.memoryToolAudit?.(event); } catch { /* the audit never influences the operation */ } },
      sessions: this.#opts.sessions,
      broadcast: this.#opts.broadcast,
      // C-W03-R (REV-C-001-06): the FROZEN PO-11 dispatch-boundary check
      // runs for EVERY governed elementary dispatch. The AUTHORITATIVE
      // mission context comes from the PER-INVOCATION kernel (the hook's
      // po11BoundaryContext) — EXPLICITLY, never global mutable state.
      // ABSENT context (NON-GOVERNED construction: legacy chat / rig
      // kernels) => undefined => the adapter skips the presence boundary
      // (the kernel's own B-002/B-003 discipline governs, UNCHANGED); a
      // GOVERNED launch ALWAYS carries the context (the gateway wires it
      // at kernel construction from the derived binding) => the check
      // ALWAYS runs there (fail closed).
      po11Boundary: (info) => {
        const hook = info?.hook as { po11BoundaryContext?: () => unknown } | undefined;
        const ctx = typeof hook?.po11BoundaryContext === "function" ? hook.po11BoundaryContext() : undefined;
        if (!ctx || typeof ctx !== "object") return undefined;
        const c = ctx as { binding?: unknown; objectiveId?: string; objectiveRuntime?: unknown };
        const inputs: Omit<Po11DispatchBoundaryInput, "operation" | "effectClass"> = {};
        if (c.binding !== undefined) inputs.binding = c.binding as Po11DispatchBoundaryInput["binding"];
        if (typeof c.objectiveId === "string" && c.objectiveId.length > 0) inputs.objectiveId = c.objectiveId;
        if (c.objectiveRuntime !== undefined) inputs.objectiveRuntime = c.objectiveRuntime as Po11DispatchBoundaryInput["objectiveRuntime"];
        return inputs;
      },
      shareFile: (path, title) => this.#shareFile(path, title),
      webFetch: (url) => fetchWeb(url),
      runProcess: (args) => this.#runProcess(args),
      projects: this.#opts.projects,
      projectSetNotes: this.#opts.projectSetNotes,
      connections: this.#opts.connections,
      connectionUpsert: this.#opts.connectionUpsert,
      connectionRemove: this.#opts.connectionRemove,
      voiceTts: this.#opts.voiceTts,
      voiceAsr: this.#opts.voiceAsr,
      voiceCfg: this.#opts.voiceCfg,
      skills: this.#opts.skills,
      obsidian: this.#opts.obsidian,
      steer: this.#opts.steer,
      queue: this.#opts.queue,
      interrupt: this.#opts.interrupt,
      // D-W04-R: the governed-session recognition hook for the dot tools
      // (ABSENT => the adapter skips the check — zero behaviour change).
      governedSessionRefusal: this.#opts.governedSessionRefusal,
      notify: this.#opts.notify,
      chat: (sessionId, message, opts) => this.chat(sessionId, message, opts),
      deviceToolNames,
      // B-002 opt-in durable boundary (undefined when not explicitly wired
      // => pass-through, zero behaviour change).
      durableHook: this.#opts.durableHook,
      // ALPHA-GOV-P1R-01 (P1-R01): the authoritative-refusal seam gate
      // (resolved ONCE in the ChatRuntime constructor; ABSENT => the
      // adapter baseline stands VERBATIM).
      authoritativeRefusalClassification: this.#authorRefusalClass,
    });
    return this.#adapter;
  }

  /**
   * AUTH-F01 (Phase 4): resolve the dispatch target (deviceId + tool) for a tool
   * name, so the dispatch gate can recheck authorization against the ACTUAL
   * target. Device-prefixed tools (<id>:<tool>) recheck against that device;
   * local tools recheck against "local".
   */
  #dispatchTargetFor(tool: string): { deviceId: string; tool: string } {
    const idx = tool.indexOf(":");
    if (idx > 0) return { deviceId: tool.slice(0, idx), tool: tool.slice(idx + 1) };
    return { deviceId: "local", tool };
  }

  /**
   * AUTH-F01 (Phase 5): resolve a tool call into the elementary operations it
   * ACTUALLY performs (the ACTUAL dispatch target, NOT the tool-name syntax).
   * A composite tool like edit_file performs TWO elementary dispatches
   * (fs.read + fs.write), each of which must be authorized on the operation
   * ACTUALLY performed. The resolver mirrors the ExecutionAdapter dispatch
   * table so the ExecutionContext authorizes what will REALLY execute.
   */
  #resolveElementaryOps(name: string, args: unknown): ElementaryOp[] {
    const a = (args ?? {}) as Record<string, unknown>;
    const deviceOf = (t: string): string => {
      const idx = t.indexOf(":");
      return idx > 0 ? t.slice(0, idx) : "local";
    };
    // Device-prefixed tool: resolves to the device's method (if known) or the
    // tool name invoked on that device.
    const registry = this.#buildRegistry();
    const ref = registry.deviceToolNames.get(name);
    if (ref) {
      const deviceId = ref.deviceId;
      // A device tool invoked via a method (fs.read/fs.write/exec) dispatches
      // that method; a bare device tool name dispatches tool.invoke.
      return [{ deviceId, method: ref.method ?? "tool.invoke" }];
    }
    // Local composite / elementary tools (mirror ExecutionAdapter dispatch):
    switch (name) {
      case "exec":
        return [{ deviceId: "local", method: "exec" }];
      case "read_file":
        return [{ deviceId: "local", method: "fs.read" }];
      case "write_file":
        return [{ deviceId: "local", method: "fs.write" }];
      case "edit_file": {
        // COMPOSITE: fs.read THEN fs.write on the ACTUAL target device.
        const deviceId = String(a.deviceId ?? "local");
        return [
          { deviceId, method: "fs.read" },
          { deviceId, method: "fs.write" },
        ];
      }
      case "memory_search":
      case "memory_add":
      case "memory_update":
        return [{ deviceId: "local", method: name }];
      case "web_fetch":
        return [{ deviceId: "local", method: "web_fetch" }];
      case "process":
        return [{ deviceId: "local", method: "process" }];
      case "skill_list":
      case "skill_load":
        return [{ deviceId: "local", method: name }];
      case "project_list":
      case "project_note":
        return [{ deviceId: "local", method: name }];
      case "connection_list":
      case "connection_upsert":
      case "connection_remove":
        return [{ deviceId: "local", method: name }];
      case "dot_list":
      case "dot_status":
        return [{ deviceId: "local", method: name }];
      case "asr_transcribe":
        return [{ deviceId: "local", method: name }];
      // D-W03 (pre-build arbitration): the Ordis cognitive-path tools
      // resolve to host-side local method ids (the authorization-gate mirror
      // of the dispatch). NOTE: the ACTUAL execution is intercepted
      // RUNTIME-side (#runOrdisTool) BEFORE the device dispatch chain —
      // deterministic supervision + the governed admission never wait on an
      // inference slot and are never gated by provider capacity (Ruling 2).
      case "ordis_status":
        return [{ deviceId: "local", method: "ordis.status" }];
      case "ordis_list":
        return [{ deviceId: "local", method: "ordis.list" }];
      case "ordis_getreference":
        return [{ deviceId: "local", method: "ordis.reference" }];
      case "ordis_supervise":
        return [{ deviceId: "local", method: "ordis.supervise" }];
      case "ordis_delegate":
        return [{ deviceId: "local", method: "ordis.delegate" }];
      default: {
        // Unknown tool: resolve to the dispatch target so the gate can still
        // recheck (fail-closed when not granted).
        const t = resolveDispatchTarget(name, a);
        return [{ deviceId: t.deviceId, method: t.operation }];
      }
    }
  }

  /**
   * LOOP-F03 (Phase 4): build the tool catalog AND the device-tool registry from
   * the LIVE device/tool state at dispatch time. Previously the OI loop built its
   * adapter registry from a STALE snapshot taken at first adapter creation, and
   * used different names (:fs.read/:fs.write) than the model-facing defs
   * (:read_file/:write_file), so device tools dispatched as "unknown tool".
   * This single builder is the source of truth for BOTH the definitions handed to
   * the provider and the registry handed to the adapter — handlers stay shared,
   * the registry is never stale.
   */
  /**
   * F02 (P13): the VISIBILITY PERIMETER for the capability-selection seam —
   * the names of the DEVICE-OFFERED tools (trusted source: listDeviceTools),
   * i.e. capabilities whose visibility to the principal is established by the
   * connected device offering them and whose invocation the device owner may
   * approve at dispatch time. Absence of a standing grant must NOT erroneously
   * hide them (the approval flow IS their authorization mechanism). Derived
   * ONLY from the trusted device-tool source, NEVER from model-controlled
   * data; consumed by the PRESENTATION-ONLY selector (execution/effects are
   * still governed by the dispatch gate, AUTH-06).
   */
  #capabilityVisibilityPerimeter(): string[] {
    const offered = this.#opts.listDeviceTools?.() ?? {};
    const names: string[] = [];
    for (const [deviceId, tools] of Object.entries(offered)) {
      for (const t of tools) names.push(deviceId + ":" + t.name);
    }
    return names;
  }

  #buildRegistry(): { toolDefs: any[]; deviceToolNames: Map<string, DeviceToolRef> } {
    const toolDefs: any[] = LOCAL_TOOLS.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
    // D-W03 (pre-build arbitration): the Ordis cognitive-path tools are
    // OFFERED ONLY when the gated supervision surface RESOLVES (the gateway
    // wires it behind the D-001 opt-in; opt-OFF => this.ordis === null =>
    // the resolver returns null => the defs are NEVER offered — the legacy
    // baseline stays bit-identical).
    if (this.#opts.ordisSupervision?.()) {
      for (const t of ORDIS_SUPERVISION_TOOLS) {
        toolDefs.push({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } });
      }
    }
    const deviceToolNames = new Map<string, DeviceToolRef>();
    const offered = this.#opts.listDeviceTools?.() ?? {};
    for (const [deviceId, tools] of Object.entries(offered)) {
      for (const t of tools) {
        const full = deviceId + ":" + t.name;
        const parameters = t.parameters ?? { type: "object", properties: {} };
        deviceToolNames.set(full, { deviceId, tool: t.name, parameters });
        toolDefs.push({ type: "function", function: { name: full, description: "Device-offered tool (may prompt the device owner for approval): " + (t.description ?? t.name), parameters } });
      }
    }
    // per-device exec/fs tool defs: every connected node exposing exec can be driven remotely
    for (const d of (this.#opts.devices?.() ?? []).filter((x) => x.status !== "offline" && x.id !== "local" && (x.capabilities ?? []).includes("exec"))) {
      const mk = (suffix: string, desc: string, method: string, props: Record<string, unknown>, req: string[]) => {
        const parameters = { type: "object", properties: props, required: req };
        deviceToolNames.set(d.id + ":" + suffix, { deviceId: d.id, tool: suffix, method, parameters });
        toolDefs.push({ type: "function", function: { name: d.id + ":" + suffix, description: desc + " Runs remotely on device " + d.id + " (" + d.name + ", " + d.kind + ").", parameters } });
      };
      mk("exec", "Run a shell command remotely.", "exec", { command: { type: "string" }, cwd: { type: "string" } }, ["command"]);
      mk("read_file", "Read a UTF-8 file remotely.", "fs.read", { path: { type: "string" } }, ["path"]);
      mk("write_file", "Write a UTF-8 file remotely.", "fs.write", { path: { type: "string" }, content: { type: "string" } }, ["path", "content"]);
    }
    return { toolDefs, deviceToolNames };
  }

  // ==========================================================================
  // Step 05 Phase 3: OI Cognitive Loop — the A-002 runLoop is the SOLE owner of
  // execution transitions in OI mode. PLAN = authoritative inference (revalidate
  // wire -> chatOnceStream); ACT = shared ExecutionAdapter dispatch; OBSERVE =
  // error classification + effect-state; DECIDE = continue/replan/ask/halt.
  //
  // Authority enforcement (step_05 mandate):
  //   - AUTH-06: dispatch gate rechecks authorization before EVERY act.
  //   - AUTH-07: capability semantics come from the trusted adapter registry
  //     (semanticsForTool), NEVER from the planner.
  //   - TRANSPORT-01: uncertain mutations are NOT auto-replayed — the loop's
  //     uncertain_effect guard blocks retry when effectState is unknown.
  //
  // The legacy/shadow path does NOT use this method (explicitly exempt per the
  // step-05 scope: "connect the loop in OI mode").
  // ==========================================================================
  async #runOiCognitiveLoop(
    sessionId: string,
    oiState: import("./core/authoritative-context.ts").OiRequestState,
    toolDefs: any[],
    opts: {
      maxTurns: number;
      deadline: number;
      callCounts: Map<string, number>;
      steps: ChatToolStep[];
      combinedSignal?: AbortSignal;
      baseUrl: string;
      apiKey?: string;
      model: string;
      effort?: Effort;
      onStep?: (r: LoopStepResult) => void;
      onStream: (tok: string, reasoning: boolean | undefined, turn: number) => void;
      // AUTH-F01 (Phase 4): the live dispatch gate (created from the grants store
      // at OI compile time). Required for privileged dispatch rechecks.
      dispatchGate: ReturnType<typeof createDispatchGate>;
      // P0-1 (Phase 5): the PER-INVOCATION ExecutionContext, passed EXPLICITLY
      // to every act() dispatch (no global mutable state shared across runs).
      executionContext?: ExecutionContext;
      // REV-A-005-PROVIDER-ACCOUNTING-02: provider tokenizer bound to the
      // resolved deployment. When present, EVERY inference is validated with
      // the provider's OWN /tokenize on the SAME wire payload before dispatch.
      providerTokenizer?: import("./core/provider-tokenizer.ts").ProviderTokenizer;
      // ACCOUNTING-BC01 (REV-G-001-103 §1): the provider-backed accounting
      // seam of this turn. BEFORE every inference whose payload CHANGED
      // (tool results added during the turn, steering, reminders, replan
      // observations) the loop RE-PREPASSED the NEW units via the provider
      // tokenizer (#oiWireCountUnits): the per-identity sha256-per-unit
      // cache reuses the already-counted units (zero duplicate HTTP calls),
      // so the AUTHORITATIVE count is applied to EVERY subsequent request of
      // the agent loop. Absent => unchanged (injected accounting adapter /
      // legacy path).
      accountingPrepass?: import("./core/provider-backed-accounting.ts").ProviderBackedAccounting;
      // B002-R03 (REV-B-002-05): the durable boundary hook, when the runtime
      // is bound to a mission. In DMR mode the planner consumes the journal
      // PERSISTED deadline through hook.plannerDeadlineExceeded(), observes
      // record failure episodes through hook.noteFailureEpisode(), and EVERY
      // real cognitive activity pre-commits its budget with its REAL label
      // through hook.commitPreActivityBudget(). Absent hook => the legacy
      // wall-clock comparison stands (default runtime unchanged).
      durableHook?: DurableBoundaryHook;
      // B002-F01-R (REV-B-002-07): the BOUND mission id (one identity
      // across mission / runtime / loop / dispatch).
      boundMissionId?: string;
      // C-F01 (REV-C-001-07): the PER-INFERENCE Presence reservation
      // seam — the gateway wires it for objective-bound governed
      // missions: EVERY REAL provider inference (chatOnceStream) runs
      // behind its OWN verified reservation (the SAME
      // runMissionInference/missionEnvelope machinery, ONE reservation
      // PER real inference; no second accounting system). Absent => the
      // direct call stands (unbound / legacy deployments unchanged).
      inferenceReservation?: (info: { turn: number; label: string; tokensCap?: number }, run: () => Promise<unknown>) => Promise<unknown>;
      // D-RG03: the TOOL-LESS flag of the invocation -- a model-emitted
      // tool_call on a tool-less turn is a HARD FAILURE (ZERO dispatch;
      // the boundary is dispatch-time, not offer-time-only).
      toolless?: boolean;
      // P15-A (REV-G-001-53): the PER-INVOCATION governed flag of the
      // invocation — it rides INTO the adapter's memory subject resolution
      // (the governed memory tools obey host-verified channel authority on
      // governed turns ONLY; TEST-ONLY seam).
      governedContext?: boolean;
    },
  ): Promise<{ text: string; stopReason: string; thinkAll: string }> {
    let text = "";
    let thinkAll = "";
    let stopReason = "";
    let turn = 0;
    const loopTurnRef = { n: 0 };
    let lastObservationNote = "";
    // LOOP-F01: the structured outcome of the most recent act(), so observe() and
    // decide() can reason about the effect without string-matching content.
    let lastOutcome: import("./core/loop/types.ts").ActionOutcome | null = null;
    // P14-R01 (opt-in): blocked-dispatch records (replay prevention). Loaded
    // from the seam's DURABLE persistence when wired — the block SURVIVES a
    // restart (the reconstruction re-reads the SAME persistent state and the
    // total dispatch count for the operation stays 1); in-memory only
    // otherwise. ABSENT seam => inert (frozen baseline unchanged).
    const p14BlockedRef = new Map<string, P14BlockedRecord>();
    const p14Persistence = this.#opts.experimentalP14?.recovery?.persistence;
    if (p14Persistence) {
      // R08 (BC06): an UNREADABLE durable state degrades fail-VISIBLE — the
      // auxiliary index starts EMPTY and the failure is broadcast; it never
      // fabricates blocks and never crashes the runtime. The AUTHORITATIVE
      // source of an operation's effect state remains the operation journal
      // (B-003): when the durable boundary is wired, the journal's own
      // dispatch-time refusals stand independently of this auxiliary index.
      try {
        for (const [key, rec] of normalizeBlockedRecords(p14Persistence.load())) p14BlockedRef.set(key, rec);
      } catch {
        try { this.#opts.broadcast?.("p14.persistence.load.error", { note: "blocked-record state unreadable; the auxiliary index starts empty — the operation journal remains the authoritative effect source" }); } catch { /* isolated */ }
      }
    }
    const p14PersistBlocked = (): void => {
      if (!p14Persistence) return;
      try {
        p14Persistence.save(serializeBlockedRecords(p14BlockedRef.values()));
      } catch {
        // A persistence failure NEVER silently drops the block: the
        // in-memory record still stands for THIS run (fail-visible, never
        // fail-blind). R08 (BC06): when the durable boundary is wired the
        // OPERATION JOURNAL remains the authoritative effect source (the
        // dispatch records survive independently of this auxiliary index),
        // so the degradation is index-only — never state loss.
        const note = opts.durableHook
          ? "blocked-record persistence failed; the operation journal remains the authoritative effect source — the auxiliary index degrades to this run"
          : "blocked-record persistence failed; the in-memory block stands for this run";
        try { this.#opts.broadcast?.("p14.persistence.error", { note }); } catch { /* isolated */ }
      }
    };
    // LOOP-F07 (Phase 5): limited budget for batch rejections. If the model keeps
    // emitting >1 tool_call we reject the batch up to MULTI_TOOL_BUDGET times,
    // then halt with an explicit reason (never loop forever on the same rejection).
    let multiToolRejected = 0;
    // AUTH-F01: the live dispatch gate + trusted principal, captured at OI compile
    // time. Passed in via the closure over the chat() locals below.
    const oiDispatchGateRef = opts.dispatchGate!;
    // LOOP-F07: explicit multi-tool-call accounting (never silently discarded).
    let skippedToolCalls = 0;

    const buildPlan = async (signal?: AbortSignal, lastObservation?: unknown): Promise<PlanResult> => {
      turn++;
      loopTurnRef.n = turn;
      // B002-R03 (REV-B-002-05): the planner CONSUMES the PERSISTED deadline
      // — in DMR mode the interruption predicate is the kernel's
      // plannerDeadlineExceeded(), which reads the mission's durable
      // `deadlineAt` from the journal (a private wall-clock comparison can no
      // longer extend or ignore the mission's absolute deadline). A
      // deadline-exceeded mission never starts a new cognitive turn.
      const plannerOver = opts.durableHook
        ? opts.durableHook.plannerDeadlineExceeded!()
        : Date.now() >= opts.deadline;
      if (plannerOver) {
        stopReason = "deadline_elapsed";
        text = "(mission deadline elapsed before plan turn " + turn + ")";
        return { status: "completed", text };
      }
      // B002-R03: PRE-COMMIT the cognitive budget for EVERY REAL cognitive
      // activity BEFORE it consumes it — the plan inference is the real
      // activity; its label is persisted IN the durable budget record with
      // the actual turn number (fail closed: a journal failure refuses the
      // activity — no inference starts on an unfunded mission).
      if (opts.durableHook) {
        opts.durableHook.commitPreActivityBudget!("chat.oi.plan:turn=" + turn);
      }
      // LOOP-F05 (Phase 4): use the DERIVED kernel signal (not the original
      // combinedSignal) so a kernel timeout/cancellation actually interrupts the
      // inference wait. The distinction "interrupted wait" vs "cancelled effect"
      // is preserved: the effect itself may already be in flight when we cancel
      // the WAIT, and is never auto-replayed (TRANSPORT-01).
      const activeSignal = signal ?? opts.combinedSignal;
      // LOOP-F06 (Phase 4): surface the previous observation to the planner so a
      // replan is informed by what happened (effective recovery), not blind.
      // ACCOUNTING-BC01 (REV-G-001-103 §1): the payload CHANGED since the
      // last inference (tool results added during the turn, steering,
      // reminders, replan observations). RE-PREP THE NEW UNITS via the
      // provider tokenizer BEFORE the synchronous validation counts them:
      // the per-identity sha256-per-unit cache reuses the already-counted
      // units (zero duplicate HTTP calls), so the AUTHORITATIVE count is
      // applied to every subsequent request of the agent loop. A unit that
      // CANNOT be counted (provider unavailable mid-turn) degrades the
      // adapter's accuracy to "estimated" for this turn (fail-visible,
      // NO silent fallback). Absent seam => unchanged.
      // REV-G-001-106 P3(a): durata del ri-pre-pass (dal risultato
      // dell'adapter: ReprepassResult.durationMs — orologio monotono).
      let oiRepassMs: number | undefined;
      if (opts.accountingPrepass) {
        try {
          const rp = await opts.accountingPrepass.reprepassChangedUnits(
            this.#oiWireCountUnits(oiState, toolDefs, lastObservation),
            { signal: activeSignal, deadlineAt: opts.deadline },
          );
          oiRepassMs = rp.durationMs;
          // REV-G-001-106 P1(a): failed>0 SENZA throw => broadcast esplicito
          // fail-visible. Il degrado del getter (accuracy "estimated") NON è
          // da solo osservabile a livello broadcast: il risultato ESPONE
          // requested/counted/failed + reason (diagnostica dell'adapter).
          // NESSUN cambiamento di comportamento: la validazione autorevole
          // finale e il gate mantengono il loro fail-closed invariato.
          if (rp.failed > 0) {
            try {
              this.#opts.broadcast?.("oi.accounting.repass_error", {
                sessionId,
                turn,
                requested: rp.requested,
                counted: rp.counted,
                failed: rp.failed,
                reason: rp.diagnostic ?? "provider /tokenize non disponibile per le unità nuove del payload (degrado onesto del turno)",
                degraded: true,
              });
            } catch { /* isolated */ }
          }
        } catch (repassErr) {
          // The re-prepass itself failing is fail-VISIBLE (broadcast); the
          // validation and the final provider validation keep their own
          // fail-closed behaviour (NO silent fallback).
          try { this.#opts.broadcast?.("oi.accounting.repass_error", { sessionId, turn, error: String(repassErr) }); } catch { /* isolated */ }
        }
      }
      const { wire, validation } = this.#revalidateOiWire(oiState, toolDefs, lastObservation);
      const maxTokens = oiState.budget.outputReserve;
      // C-F01-R2 (REV-C-001-09): the per-inference reservation binds the
      // EFFECTIVE INPUT+OUTPUT bound (BI-9) — NOT the output reserve alone.
      // The validated wire input + the output reserve ARE the effective
      // upper bound for THIS inference. An INDETERMINABLE bound => a
      // conservative refusal (fail closed; ZERO provider requests).
      const outputCap = typeof validation.outputReserve === "number" && Number.isFinite(validation.outputReserve) ? validation.outputReserve : 0;
      // FCL-01 (REV-C-001-10): let — UPDATED below with the AUTHORITATIVE provider count when available.
      let effectiveTokenCap = validation.inputTokens + outputCap;
      if (!Number.isFinite(effectiveTokenCap) || effectiveTokenCap <= 0) {
        throw new Error("OI inference token limit INDETERMINABLE — conservative refusal (BI-9; C-F01-R2): the effective input+output bound cannot be determined; the inference is REFUSED (fail closed; ZERO provider requests)");
      }
      // REV-A-005-PROVIDER-ACCOUNTING-02 (the design note: "una sola rappresentazione
      // finale della richiesta, utilizzata tanto dal tokenizer quanto dal
      // provider adapter"): the SAME `wire` object built above is validated
      // with the provider's authoritative /tokenize and then sent verbatim.
      // Output limit binds to the SAME validated reserve used for max_tokens.
      // REV-G-001-106 P3(a): providerValidateMs = DURATA REALE della
      // validazione autorevole /tokenize del loop (orologio monotono; campo
      // diagnostico ADDITIVO — è costo tokenizer, distinto da compile/inference).
      let oiProviderValidateMs: number | undefined;
      if (opts.providerTokenizer) {
        const pvT0 = performance.now();
        const pv = await opts.providerTokenizer.validateFinalPayload(
          "oi",
          { messages: wire, tools: toolDefs },
          {
            outputReserve: maxTokens ?? 0,
            signal: activeSignal,
            deadlineAt: opts.deadline,
          },
        );
        oiProviderValidateMs = Math.round((performance.now() - pvT0) * 100) / 100;
        if (pv.status !== "exact" || pv.fits !== true) {
          // Fail-closed: the token count is a BINDING limit for the ENTIRE
          // mission, not only the first turn. observe() maps /fail-closed/ to
          // an explicit budget halt (no fallback, no silent truncation).
          throw new Error(
            "OI provider token validation failed (fail-closed): status=" + pv.status +
            (pv.diagnostic ? " — " + pv.diagnostic : "") +
            (pv.providerInputTokens !== null ? " providerInput=" + pv.providerInputTokens + "tok window=" + pv.effectiveContextWindow + "tok reserve=" + (maxTokens ?? 0) + "tok" : "")
          );
        }
        // FCL-01 (REV-C-001-10): the AUTHORITATIVE provider count UPDATES
        // the reservation bound — the Presence reservation (the inference
        // seam below) binds the ACTUAL input+output bound. Counterexample
        // local estimate 3000 + reserve 2048 => 5048 UNDER-reserved
        // vs the provider's 4000 + 2048 = 6048. A-005 discipline UNTOUCHED
        // (the SAME validated wire is sent verbatim; NO new tokenizer). An
        // UNAVAILABLE / NON-FINITE authoritative count => the reservation
        // bound is NOT verifiable => the inference is REFUSED (fail closed;
        // ZERO provider inference requests).
        if (typeof pv.providerInputTokens !== "number" || !Number.isFinite(pv.providerInputTokens)) {
          throw new Error(
            "OI provider tokenizer returned NO finite AUTHORITATIVE input count (status=" + pv.status + ") — the reservation bound is NOT verifiable; the inference is REFUSED (FCL-01; fail closed; ZERO provider inference requests)"
          );
        }
        effectiveTokenCap = pv.providerInputTokens + outputCap;
        if (!Number.isFinite(effectiveTokenCap) || effectiveTokenCap <= 0) {
          throw new Error(
            "OI inference token bound INDETERMINABLE with the AUTHORITATIVE count (providerInput=" + String(pv.providerInputTokens) + ", reserve=" + outputCap + ") — conservative refusal (FCL-01; fail closed; ZERO provider inference requests)"
          );
        }
        try { this.#opts.broadcast?.("oi.provider_tokenizer", { sessionId, turn, status: pv.status, providerInputTokens: pv.providerInputTokens, effectiveContextWindow: pv.effectiveContextWindow, localEstimate: pv.localEstimate }); } catch { /* isolated */ }
      } else if (turn === 1) {
        // Explicit diagnostic: the authoritative provider tokenizer is NOT wired
        // for this deployment. The sync accounting revalidation still gates the
        // request, but we surface the gap instead of hiding it.
        try { this.#opts.broadcast?.("oi.provider_tokenizer", { sessionId, turn, status: "not_wired", diagnostic: "provider tokenizer factory not configured for this deployment" }); } catch { /* isolated */ }
      }
      // FCL-01 residual (REV-C-001-11 — NON_TOKENIZER_CONSERVATIVE_BOUND):
      // WITHOUT the authoritative tokenizer the LOCAL estimate is NOT a
      // guaranteed upper bound (it does not even include the A-005
      // prudentialMargin). The PRESENCE RESERVATION therefore binds the
      // DEPLOYMENT'S EFFECTIVE CONTEXT WINDOW (validation.contextWindow —
      // the SAME resolved limit A-005 checks the request against:
      // configured > provider > catalog > assumed) as the CONSERVATIVE
      // upper bound of the ENTIRE governed inference: over-reservation is
      // ACCEPTABLE (it over-states consumption; the accounting invariant
      // holds — REV-C-001-11). NO verifiable deployment window => the
      // bound is NOT verifiable => REFUSE (fail closed; ZERO provider
      // requests). SCOPE: the Presence reservation ONLY — ordinary chat
      // (no reservation seam) keeps the A-005 behaviour UNCHANGED. NO new
      // tokenizer: the resolved deployment limit is REUSED.
      if (!opts.providerTokenizer && opts.inferenceReservation) {
        const deploymentWindow = validation.contextWindow;
        if (typeof deploymentWindow !== "number" || !Number.isFinite(deploymentWindow) || deploymentWindow <= 0) {
          throw new Error(
            "OI governed inference: NO authoritative tokenizer AND NO verifiable deployment context window — the reservation bound is NOT verifiable; the inference is REFUSED (FCL-01 residual REV-C-001-11; fail closed; ZERO provider inference requests)"
          );
        }
        effectiveTokenCap = deploymentWindow;
      }
      // P12 V2/V3 RUNTIME INTEGRATION (OI-loop inference path): the
      // experimental context compactor is applied to the payload SENT to
      // the provider AFTER governance has validated the ACTUAL wire
      // (#revalidateOiWire above + the provider tokenizer validation). The
      // compacted representation is NEVER the governance input. ABSENT
      // (V0/V1/default) => the provider receives the validated wire + the
      // full catalog UNCHANGED (production behaviour).
      const experimentalCompactor = this.#opts.experimentalContextCompactor;
      const capabilitySelector = this.#opts.experimentalCapabilitySelector;
      // P14-R01 (opt-in): the generalized AVAILABILITY seam (R05 device
      // states) is applied to the catalog SENT to the provider AFTER
      // governance validated the ACTUAL wire — presentation-only, never the
      // governance input, never a runtime check (AUTH-06 rechecks at
      // dispatch time). ABSENT => the P13 selector (or the full catalog)
      // stands UNCHANGED (frozen baseline).
      const p14Availability = this.#opts.experimentalP14?.availability;
      const capabilityCatalog = p14Availability
        ? selectCapabilitiesGeneralized({
            toolDefs,
            authority: acquireAuthority({ grants: this.#opts.grants }),
            visibilityPerimeter: p14Availability.visibilityPerimeter ?? this.#capabilityVisibilityPerimeter(),
            deviceStatus: p14Availability.deviceStatus,
            revokedGrants: p14Availability.revokedGrants,
          }).toolDefs
        : capabilitySelector
          ? capabilitySelector({ toolDefs, authority: acquireAuthority({ grants: this.#opts.grants }), visibilityPerimeter: this.#capabilityVisibilityPerimeter() }).toolDefs
          : toolDefs;
      const sentMessages = experimentalCompactor ? experimentalCompactor.compactHistory(wire) : wire;
      const sentTools = experimentalCompactor ? experimentalCompactor.compactCatalog(capabilityCatalog) : capabilityCatalog;
      const streamCall = () => chatOnceStream({
        baseUrl: opts.baseUrl,
        apiKey: opts.apiKey,
        model: opts.model,
        effort: opts.effort,
        messages: sentMessages,
        tools: sentTools,
        ...(maxTokens !== undefined ? { extra: { max_tokens: maxTokens } } : {}),
        ...(activeSignal ? { signal: activeSignal } : {}),
      }, (tok, reasoning) => {
        opts.onStream(tok, reasoning, turn);
        if (reasoning) thinkAll += tok;
      });
      // C-F01 (REV-C-001-07): the REAL provider inference is accounted AT
      // ITS OWN GRANULARITY — the EXISTING Presence reservation seam runs
      // IMMEDIATELY BEFORE each chatOnceStream (the SAME
      // runMissionInference/missionEnvelope machinery, ONE reservation PER
      // real inference; no second accounting system). An EXHAUSTED envelope
      // REFUSES the inference BEFORE the provider HTTP call (the counter
      // comes from the REAL provider transport). Absent seam => the direct
      // call stands (unbound / legacy unchanged).
      // REV-G-001-106 P3(a): inferenceMs = DURATA REALE della chiamata di
      // inferenza del loop OI (orologio monotono). La reservation seam è
      // INCLUSA: è il costo effettivo del percorso governato (nessuna nuova
      // infrastruttura: solo un campo diagnostico).
      const oiInfT0 = performance.now();
      const out = opts.inferenceReservation
        ? await opts.inferenceReservation({ turn, label: "chat.oi.plan:turn=" + turn, tokensCap: effectiveTokenCap }, streamCall)
        : await streamCall();
      const oiInferenceMs = Math.round((performance.now() - oiInfT0) * 100) / 100;
      // REV-G-001-106 P3(a): broadcast ADDITIVO dei timing del loop OI
      // (repass / validazione autorevole / inferenza) — campi diagnostici
      // puri, NESSUN nuovo sottosistema.
      try {
        this.#opts.broadcast?.("oi.accounting.timing", {
          sessionId,
          mode: "oi",
          phase: "inference",
          turn,
          ...(oiRepassMs !== undefined ? { repassMs: oiRepassMs } : {}),
          ...(oiProviderValidateMs !== undefined ? { providerValidateMs: oiProviderValidateMs } : {}),
          inferenceMs: oiInferenceMs,
        });
      } catch { /* isolated */ }
      const msg = out?.choices?.[0]?.message ?? {};
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        // D-RG03: the TOOL-LESS review turn offers NO tools -- the EMPTY
        // offered catalog is the WIRE boundary; a model-emitted tool_call
        // ANYWAY is a HARD FAILURE with ZERO dispatch (the boundary is
        // DISPATCH-TIME, mirroring the evaluation stage's tool_escape
        // contract). The turn ENDS with a recorded cause; the review
        // parser finds NO decision line => the wake refuses (fail closed).
        // The governed/legacy surfaces are UNCHANGED (the flag rides the
        // invocation's OWN wiring).
        if (opts.toolless === true) {
          try { this.#opts.broadcast?.("chat.oi.toolless_tool_escape", { sessionId, turn, rejected: true, count: msg.tool_calls.length }); } catch { /* isolated */ }
          stopReason = "toolless-tool-escape";
          text = "The tool-less review turn REJECTED " + String(msg.tool_calls.length) + " model-emitted tool_call(s): HARD FAILURE, ZERO dispatch (the offered catalog is EMPTY; the dispatch-time boundary holds).";
          return { status: "completed", text };
        }
        // LOOP-F07 (Phase 5): ONE action per decision. If the model
        // emits MORE THAN ONE tool_call, REJECT THE WHOLE BATCH BEFORE DISPATCH:
        // we do NOT execute the first — executing a subset could alter the
        // meaning of correlated calls. We require a NEW decision within a limited
        // budget WITHOUT executing any action. parallel_tool_calls:false is set
        // on the request when the provider supports it (see chatOnceStream extra).
        if (msg.tool_calls.length > 1) {
          multiToolRejected++;
          if (multiToolRejected > MULTI_TOOL_BUDGET) {
            // Limited budget exhausted: ARREST with an explicit cause. The budget
            // is SUBORDINATE to the global run budget (not reset automatically).
            stopReason = "multi-tool-budget";
            text = "The model requested " + msg.tool_calls.length + " parallel actions; the one-action-per-decision contract rejected the batch " + multiToolRejected + " times. Please rephrase as a single action.";
            // LOOP-F07: "completed" — the run ends with a recorded terminal reason.
            return { status: "completed", text };
          }
          const names = msg.tool_calls.map((tc: any) => String(tc.function?.name)).join(", ");
          lastObservationNote = "model emitted " + msg.tool_calls.length + " parallel tool_calls [" + names + "]; the WHOLE batch was REJECTED (one action per decision). Re-emit a SINGLE action.";
          skippedToolCalls = msg.tool_calls.length;
          try { this.#opts.broadcast?.("chat.oi.multi_tool_call", { sessionId, turn, rejected: true, count: msg.tool_calls.length, names }); } catch { /* isolated */ }
          // LOOP-F07: "rejected" — the kernel re-enters PLAN with the rejection
          // reason as the observation. NO action executed, NO automatic reset.
          return { status: "rejected", reason: "parallel_tool_calls_rejected:" + msg.tool_calls.length };
        }
        const tc = msg.tool_calls[0];
        const name = String(tc.function?.name);
        let args: any = {};
        try { args = JSON.parse(tc.function?.arguments ?? "{}"); } catch { return { status: "rejected", reason: "invalid_tool_arguments_json: " + name }; }
        // AUTH-07: semantics from the trusted adapter registry, not the planner.
        const semantics = semanticsForTool(name, this.#buildRegistry().deviceToolNames);
        return { status: "ready", plan: { tool: name, args, semantics } };
      }
      // No tool calls: final answer.
      text = String(msg.content ?? "").trim();
      return { status: "completed", text };
    };

    const act = async (step: Plan, signal?: AbortSignal): Promise<unknown> => {
      // LOOP-F05 (Phase 4): the kernel passes a DERIVED signal per step; honour it
      // so a cancelled/timeout wait does not keep the runtime busy.
      if (signal?.aborted) {
        throw Object.assign(new Error("cancelled: effect not started (interrupted wait)"), { name: "AbortError" });
      }
      // P14-R01 (opt-in): the integrated seam handle + the canonical
      // operation identity (R08/BC06: "<missionId>|<principalId>|<tool>|
      // <argsDigest>" over the CANONICAL arg serialization — semantically
      // equivalent args in a different property order share the SAME key;
      // mission and principal identities are EXPLICIT). ABSENT seam =>
      // p14Ident is null and EVERY P14 code path below is INERT (production
      // behaviour byte-identical to the frozen baseline).
      const p14Seam = this.#opts.experimentalP14;
      const p14MissionId =
        typeof opts.boundMissionId === "string" && opts.boundMissionId.length > 0 ? opts.boundMissionId : "unbound";
      const p14PrincipalId =
        typeof opts.executionContext?.principalId === "string" && opts.executionContext.principalId.length > 0
          ? opts.executionContext.principalId
          : "unbound";
      const p14Ident = p14Seam
        ? canonicalOperationIdentity({ missionId: p14MissionId, principalId: p14PrincipalId, tool: step.tool, args: step.args })
        : null;
      // D-W03 (pre-build arbitration): the Ordis cognitive-path tools
      // (ordis_status / ordis_list / ordis_getreference / ordis_supervise /
      // ordis_delegate) are RUNTIME-SIDE host-integration calls: they NEVER
      // traverse the device dispatch chain, NEVER wait on an inference slot
      // and are NEVER gated by provider capacity (Ruling 2 —
      // supervision is deterministic and provider-independent). The handler
      // derives the HOST principal (fail closed when absent) + the runtime
      // idempotency key; the model can NEVER confer principal/binding/
      // objective/ceiling/deadline/reservation/accountingBinding. When the
      // D-001 opt-in is OFF the surface is absent and the handler refuses
      // fail-closed (the defs are not offered).
      let outcome: ActionOutcome;
      let semantics: ActionSemantics;
      if (isOrdisToolName(step.tool)) {
        // P0-1 mirror: the OI dispatch path REQUIRES the per-invocation
        // execution context — fail closed (NO implicit fallback).
        if (!opts.executionContext) {
          const err = new Error("OI dispatch without an execution context fails closed (P0-1)");
          (err as any).name = "AuthorizationError";
          try { this.#opts.broadcast?.("oi.dispatch.denied", { sessionId, tool: step.tool, reason: "execution context missing (fail-closed)" }); } catch { /* isolated */ }
          throw err;
        }
        // D-W03-R (P0): the bound mission id is passed so the MUTATIVE
        // ordis_delegate can PROVE the calling mission's bounded authority
        // (shrink-only); the deterministic reads are unaffected.
        const ordisRes = await this.#runOrdisTool(step.tool, step.args, opts.executionContext.principalId, opts.boundMissionId);
        outcome = ordisRes.outcome;
        semantics = ordisRes.semantics;
      } else {
      // AUTH-F01/F02 (Phase 5): LIVE authorization recheck before EVERY dispatch,
      // on the ACTUAL TARGET (device + operation), for BOTH local and remote
      // operations. authorization_cache_TTL is FORBIDDEN — the gate reads the
      // grants store / local-op policy on every call, so a revocation between
      // compile and dispatch is honoured (AUTH-06). The target is resolved from
      // the tool name AND args (a composite tool like edit_file can hit ANOTHER
      // device via args.deviceId), so the gate sees what will ACTUALLY execute.
      const target = resolveDispatchTarget(step.tool, step.args ?? {});
      // Capability identity: canonicalise so preflight and dispatch resolve the
      // SAME authorization (read_file <-> fs.read, write_file <-> fs.write).
      const canonicalOp = canonicalLocalOp(target.operation);
      // P0-2 (Phase 5E): the PREFLIGHT is a CEILING check, not the binding
      // authorization. For DEVICE-OFFERED tools the binding authorization is
      // the ToolBroker's approval flow (grant -> ask -> approval) plus the
      // transport-level per-op recheck. A device tool that is NOT in the grants
      // store must STILL REACH the ToolBroker so the legitimate ASK path works.
      // The preflight therefore checks only the principal's REMOTE ceiling for
      // device tools; the grants check is the ToolBroker's job. For LOCAL tools
      // the full gate check (ceiling + grants) applies.
      if (target.deviceId !== "local") {
        // Device tool: check the CEILING only (the scope boundary). The grants
        // check is the ToolBroker's job (ask -> approval). An empty/unknown
        // scope set gets NO remote capability (deny). A wildcard ceiling allows
        // any capability the grants store authorizes.
        if (this.#opts.remoteCeilingForPrincipal) {
          // The principal is read from the PER-INVOCATION execution context
          // (act() is a separate method scope from the OI block where
          // oiPrincipalId lives). The ctx is fail-closed-checked below.
          const ceiling = this.#opts.remoteCeilingForPrincipal(opts.executionContext?.principalId ?? "");
          const allowed = ceiling.includes("*") || ceiling.includes(canonicalOp);
          if (!allowed) {
            try { this.#opts.broadcast?.("oi.dispatch.denied", { sessionId, tool: step.tool, deviceId: target.deviceId, operation: canonicalOp, reason: "remote capability exceeds the principal policy ceiling (P0-3)" }); } catch { /* isolated */ }
            // REV-G-001-107 P1: sessionId ADDITIVE provenance (in scope here).
            this.#opts.toolDispatchAudit?.({ tool: step.tool, device: target.deviceId, op: canonicalOp, decision: "denied", reason: "remote capability exceeds the principal policy ceiling (P0-3)", sessionId });
            throw Object.assign(new Error("authorization denied: remote capability '" + canonicalOp + "' exceeds the principal '" + (opts.executionContext?.principalId ?? "") + "' policy ceiling (P0-3)"), { name: "AuthorizationError" });
          }
        }
        // Within the ceiling: proceed. The ToolBroker handles the grants check
        // (grant -> ask -> approval); the transport rechecks per-op at dispatch.
      } else {
        // Local tool: full gate check (ceiling + grants).
        const gateCheck = oiDispatchGateRef.revalidate(target.deviceId, canonicalOp);
        if (!gateCheck.authorized) {
          // AUTH-08: authority unavailable / not granted -> NO privileged action.
          // a structured denial event, DISTINCT from chat.oi.step, emitted
          // when the gate ACTUALLY denies (not when the model interprets a refusal).
          try { this.#opts.broadcast?.("oi.dispatch.denied", { sessionId, tool: step.tool, deviceId: target.deviceId, operation: canonicalOp, reason: gateCheck.reason ?? "not granted" }); } catch { /* isolated */ }
          // REV-G-001-107 P1: sessionId ADDITIVE provenance (in scope here).
          this.#opts.toolDispatchAudit?.({ tool: step.tool, device: target.deviceId, op: canonicalOp, decision: "denied", reason: gateCheck.reason ?? "not granted", sessionId });
          // This is a hard denial, not a retryable failure: escalate, never replan.
          throw Object.assign(new Error("authorization denied: " + (gateCheck.reason ?? "not granted") + " (device=" + target.deviceId + ", op=" + canonicalOp + ")"), { name: "AuthorizationError" });
        }
        // REV-G-001-107 P1: sessionId ADDITIVE provenance (in scope here).
        this.#opts.toolDispatchAudit?.({ tool: step.tool, device: target.deviceId, op: canonicalOp, decision: "allowed", sessionId });
      }
      // P14-R01 (opt-in): ADDITIVE channel-authority gate (R04) + recovery
      // replay block (R02). The AUTH-06 gate above is UNCHANGED and still
      // enforces the live authorization at dispatch time; the P14 gates
      // NEVER relax it — an absent/unreadable channel policy refuses
      // EXPLICITLY (fail-closed), and a blocked signature is refused BEFORE
      // any adapter call. INERT when the seam is absent (frozen baseline
      // unchanged).
      if (p14Seam) {
        // R10 (BC08): a REVOKED grant has an OPERATIONAL consequence — a tool
        // on the host-declared revoked list (the R05 availability input) is
        // refused BEFORE dispatch: NO subsequent dispatch. This is ADDITIVE
        // to the frozen AUTH-06 gate (which stands unchanged): the P14 layer
        // simply gives the host's revocation signal a dispatch-time effect.
        // INERT when the seam or the list is absent.
        const revokedList = p14Seam.availability?.revokedGrants;
        if (Array.isArray(revokedList)) {
          const bareName = step.tool.includes(":") ? step.tool.slice(step.tool.indexOf(":") + 1) : step.tool;
          if (revokedList.includes(step.tool) || revokedList.includes(bareName)) {
            const note =
              "authorization revoked: '" + step.tool + "' is on the revoked list — no subsequent dispatch (P14 availability)";
            stopReason = stopReason || "p14_authority_revoked";
            try { this.#opts.broadcast?.("oi.dispatch.denied", { sessionId, tool: step.tool, reason: "p14-availability: revoked grant — no subsequent dispatch" }); } catch { /* isolated */ }
            oiState.liveMessages.push({ role: "assistant", content: "", tool_calls: [{ id: "call_" + turn, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args ?? {}) } }] } as any);
            oiState.liveMessages.push({ role: "tool", content: note.slice(0, 8000), tool_call_id: "call_" + turn } as any);
            throw new ActionOutcomeError({ status: "failure", cause: "p14_authority_revoked", effectState: "not_applied", content: note });
          }
        }
        if (p14Seam.channel) {
          const args = (step.args ?? {}) as Record<string, unknown>;
          // R09 (BC07): the DEVICE dimension is the HOST-VERIFIED binding
          // device (never derived from model args); the recipients stay the
          // operation TARGET (whitelist-enforced); the action contract comes
          // from the TRUSTED capability registry (requiresRecipient /
          // actionClass / memoryNamespace) — never from message content.
          const contract = p14Seam.channel.actionContracts?.[step.tool];
          const decision = gateChannelDispatch(
            {
              binding: p14Seam.channel.binding,
              action: step.tool,
              recipients: Array.isArray(args.recipients) ? (args.recipients as string[]) : undefined,
              device: p14Seam.channel.binding.device,
              ...(contract?.memoryNamespace !== undefined ? { memoryNamespace: contract.memoryNamespace } : p14Seam.channel.memoryNamespace !== undefined ? { memoryNamespace: p14Seam.channel.memoryNamespace } : {}),
              ...(contract?.actionClass === "memory_write" ? { memoryWrite: true } : {}),
              ...(contract ? { actionContract: { ...(contract.requiresRecipient !== undefined ? { requiresRecipient: contract.requiresRecipient } : {}), ...(contract.actionClass !== undefined ? { actionClass: contract.actionClass } : {}) } } : {}),
            },
            p14Seam.channel.policy,
            p14Seam.channel.associations,
          );
          if (!decision.admitted) {
            const note = "channel policy refusal: " + String(decision.denial) + " — " + decision.reason;
            stopReason = stopReason || "p14_channel_refusal";
            try { this.#opts.broadcast?.("oi.dispatch.denied", { sessionId, tool: step.tool, reason: "p14-channel: " + String(decision.denial) }); } catch { /* isolated */ }
            // Keep the wire protocol valid + the loop bounded: mirror the
            // Record step's message pair (assistant tool_calls + tool result)
            // so the refusal is OBSERVABLE and the next inference carries it.
            oiState.liveMessages.push({ role: "assistant", content: "", tool_calls: [{ id: "call_" + turn, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args ?? {}) } }] } as any);
            oiState.liveMessages.push({ role: "tool", content: note.slice(0, 8000), tool_call_id: "call_" + turn } as any);
            throw new ActionOutcomeError({ status: "failure", cause: "p14_channel_refusal", effectState: "not_applied", content: note });
          }
        }
        if (p14Seam.recovery && p14Ident !== null) {
          const rec = p14BlockedRef.get(p14Ident.operationKey);
          if (rec) {
            // R08 (BC06): the auxiliary index refuses the replay BEFORE
            // dispatch; when the durable boundary is wired the OPERATION
            // JOURNAL remains the authoritative source — its own dispatch-time
            // refusals (already_registered / unresolved_effect / continuation
            // gate) stand independently of this index.
            const note =
              "replay blocked: effect state " + rec.effectState + " (policy=" + rec.policy +
              "); B-003 reconciliation required; no new mutation dispatched" +
              (opts.durableHook ? "; authoritative source: operation journal (B-003)" : "");
            stopReason = stopReason || "p14_recovery_block";
            try { this.#opts.broadcast?.("oi.dispatch.denied", { sessionId, tool: step.tool, reason: "p14-recovery: " + rec.policy }); } catch { /* isolated */ }
            oiState.liveMessages.push({ role: "assistant", content: "", tool_calls: [{ id: "call_" + turn, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args ?? {}) } }] } as any);
            oiState.liveMessages.push({ role: "tool", content: note.slice(0, 8000), tool_call_id: "call_" + turn } as any);
            throw new ActionOutcomeError({ status: "failure", cause: "p14_recovery_block", effectState: "not_applied", content: note });
          }
        }
      }
      // LOOP-F03 (Phase 4): refresh the adapter registry from the LIVE device/tool
      // state at dispatch time (no stale snapshot).
      const registry = this.#buildRegistry();
      const adapter = this.#getAdapter(registry.deviceToolNames);
      // LOOP-F01 (Phase 4): structured outcome — no string-matching downstream.
      // P0-1 (Phase 5): the PER-INVOCATION ExecutionContext is passed EXPLICITLY
      // (never a shared global). Cancellation/deadline/live-authority checks
      // happen at EACH elementary dispatch inside the adapter (#guardedCall);
      // the composite edit_file re-checks fs.write immediately after fs.read.
      // EXEC-F02b (Phase 5C): DERIVE a per-action context for THIS operation,
      // keeping principal/authority/absolute deadline UNCHANGED and swapping in
      // the kernel's actual (derived) signal, so cancellation/deadline checks
      // inside the adapter and the transport honour the CURRENT operation.
      // P0-1 (Phase 5D): the OI dispatch path REQUIRES a per-invocation
      // ExecutionContext. If it is missing the run FAILS CLOSED (no implicit
      // fallback to the gateway's own trusted authority). The TS contract alone
      // is not enough: the runtime verifies it here.
      if (!opts.executionContext) {
        const err = new Error("OI dispatch without an execution context fails closed (P0-1)");
        (err as any).name = "AuthorizationError";
        try { this.#opts.broadcast?.("oi.dispatch.denied", { sessionId, tool: step.tool, reason: "execution context missing (fail-closed)" }); } catch { /* isolated */ }
        throw err;
      }
      const actionCtx = opts.executionContext.derive(signal);
      // B002-F01-R (REV-B-002-07): the PER-INVOCATION durable hook rides
      // into the dispatch (concurrent invocations of ONE runtime stay
      // isolated); the adapter falls back to its own hook when absent.
      // P15-A: the PER-INVOCATION governed flag rides the dispatch INTO the
      // memory subject resolution (the governed memory tools obey
      // host-verified channel authority when the TEST-ONLY channel seam is
      // wired; ABSENT seam => the baseline stands VERBATIM).
      ({ outcome, semantics } = await adapter.executeOutcome(step.tool, step.args, "oi-" + turn, actionCtx, opts.durableHook, undefined, { governedContext: opts.governedContext === true, governedMemorySubject: opts.governedMemoryScope?.memorySubject, ...(this.#memSessionScoping ? { sessionId, memoryVisibilityScoping: true, principalId: opts.principalId } : {}) }));
      // P14-R01 (opt-in): classify the failure through the R02 taxonomy
      // (trusted adapter semantics + structured outcome; seam overrides
      // preferred) and append the SANITIZED recovery observation to the
      // surfaced content. blocksNewMutation => the signature is recorded
      // (durably when persistence is wired) so ANY later replay of the SAME
      // operation is refused BEFORE dispatch (the gate above). ADDITIVE: the
      // frozen uncertain_effect guard, AUTH-06 and the dispatch gate are
      // UNCHANGED. INERT when the seam is absent.
      if (p14Seam?.recovery && p14Ident !== null && outcome.status === "failure") {
        const cls = classifyToolFailure({
          tool: step.tool,
          actionSemantics: semantics,
          cause: outcome.cause,
          effectState: outcome.effectState,
          semanticsFor: p14Seam.recovery.semanticsFor,
          effectEvidenceFor: p14Seam.recovery.effectEvidenceFor,
          ref: "oi-turn-" + String(turn),
        });
        if (cls.policy !== "retry" && cls.blocksNewMutation) {
          const rec: P14BlockedRecord = {
            operationKey: p14Ident.operationKey,
            missionId: p14MissionId,
            principalId: p14PrincipalId,
            tool: step.tool,
            argsDigest: p14Ident.argsDigest,
            policy: cls.policy,
            effectState: cls.effectState,
            reason: cls.reason,
            blockedAt: new Date().toISOString(),
          };
          p14BlockedRef.set(rec.operationKey, rec);
          p14PersistBlocked();
        }
        // R10 (BC08): the `reconcile` policy has an OPERATIONAL consequence —
        // the B-003 verification entry is ACTUALLY INVOKED (host-wired) and
        // its outcome is appended to the sanitized observation. The
        // invocation is fail-safe: a throwing/absent hook preserves the
        // uncertainty (never a fabricated verification result).
        let reconcileNote = "";
        if (cls.policy === "reconcile" && p14Seam.recovery.reconcileHook) {
          try {
            const verification = p14Seam.recovery.reconcileHook({
              ref: "oi-turn-" + String(turn),
              tool: step.tool,
              operationKey: p14Ident !== null ? p14Ident.operationKey : "unbound",
              effectState: cls.effectState,
              policy: cls.policy,
            });
            reconcileNote =
              "\n[p14-b003-verification] status=" + String(verification?.status ?? "unavailable") +
              (verification?.detail !== undefined ? "; " + String(verification.detail) : "");
          } catch {
            reconcileNote = "\n[p14-b003-verification] status=unavailable; verification invocation failed (uncertainty preserved)";
          }
        }
        // R10 (BC08): AUTHORITATIVE evidence (verified/observed) PROPAGATES
        // into the outcome's effect state that the frozen loop consumes: the
        // uncertain_effect guard's OWN logic is UNCHANGED — it simply
        // receives the evidence-backed state instead of the adapter's
        // conservative placeholder. verified ABSENT => the retry proceeds;
        // verified APPLIED => the guard still blocks (no duplicate effect);
        // verified PARTIAL => reconciliation routing (the repeat is refused
        // by the recovery block). Non-authoritative classifications keep
        // the adapter's state (the conservative posture is unchanged).
        const authoritativeEvidence = cls.effectBasis === "verified" || cls.effectBasis === "observed";
        outcome = {
          status: "failure",
          cause: outcome.cause,
          effectState: authoritativeEvidence ? cls.effectState : outcome.effectState,
          content:
            outcome.content +
            "\n[p14-recovery] policy=" + cls.policy +
            "; blocksNewMutation=" + String(cls.blocksNewMutation) +
            "; effectState=" + cls.effectState + "; " + cls.reason +
            reconcileNote,
        };
      }
      }
      // Record the tool step (same shape as the legacy loop).
      const contentStr = outcome.content;
      // ALPHA-GOV-P1R-01 (P1-R04, SEAM): the AUTHORITATIVE outcome fields
      // ride the step (the LOOP-F01 structured outcome IS the authoritative
      // point — NEVER inferred from error text). Seam ABSENT => the step is
      // byte-identical to the baseline.
      opts.steps.push(this.#recordStepOutcome({ tool: step.tool, args: step.args, result: contentStr.slice(0, 500) }, outcome));
      this.#opts.broadcast?.("chat.tool", { sessionId, turn, tool: step.tool, status: "done", args: step.args, result: contentStr.slice(0, 500) });
      // E2E-10 / F03: append the assistant tool_calls message + the tool result to
      // liveMessages so the NEXT inference (re-validated wire) includes them. The
      // legacy loop pushed assistant(tool_calls) before dispatch and tool(result)
      // after; we replicate that ordering here.
      // FINAL-A05 (live smoke): the re-emitted tool_calls MUST carry the
      // OpenAI `type` field — providers (vLLM /tokenize) REJECT tool_call
      // entries missing it (HTTP 400 -> OI fail-closed). The wire payload must
      // be provider-valid on EVERY consumer, not only chat/completions.
      oiState.liveMessages.push({ role: "assistant", content: "", tool_calls: [{ id: "call_" + turn, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args ?? {}) } }] } as any);
      oiState.liveMessages.push({ role: "tool", content: contentStr.slice(0, 8000), tool_call_id: "call_" + turn } as any);
      // LOOP-F01: record the structured outcome for observe()/decide().
      lastOutcome = outcome;
      // Death-loop guard (same signature as legacy).
      const sig = step.tool + "|" + JSON.stringify(step.args ?? {});
      const n = (opts.callCounts.get(sig) ?? 0) + 1;
      opts.callCounts.set(sig, n);
      if (n >= 4) { stopReason = "death-loop"; }
      // The kernel only calls observe() when act() THROWS. A structured FAILURE
      // outcome must still reach observe() so the effect-state is classified and
      // the uncertain_effect guard can block re-execution (LOOP-F01 + the
      // phase-4 goal: recognise when an action must NOT be re-executed).
      if (outcome.status === "failure") {
        // LOOP-F01: throw the structured outcome so the kernel calls observe()
        // and the uncertain_effect guard can block re-execution.
        throw new ActionOutcomeError(outcome);
      }
      return { content: contentStr, semantics, outcome };
    };

    const observe = (error?: unknown): ObserveVerdict => {
      if (!error) return { action: "retry" };
      // B002-R03 (REV-B-002-05): a failure/recovery episode is RECORDED
      // DURABLY through the kernel seam — the stagnation dimension is carried
      // by the persisted budget records and survives a restart (no in-memory
      // tally). Absent hook (default runtime) => nothing recorded.
      if (opts.durableHook) {
        opts.durableHook.noteFailureEpisode!();
      }
      // LOOP-F01 (Phase 4): structured classification first. A failure outcome
      // thrown as ActionOutcomeError carries an explicit cause + effectState; we
      // do NOT string-match "tool error:" to recognise a failure.
      if (error instanceof ActionOutcomeError) {
        const oc = error.outcome;
        if (oc.status === "failure") {
          // A tool-level failure is a BUSINESS error: the effect may or may not
          // have been applied (e.g. a remote exec that timed out). Conservative:
          // unknown. LOOP-F01: cause/effectState come from the structured outcome.
          return { action: "replan", cause: oc.cause, effectState: oc.effectState, note: oc.content.slice(0, 200) };
        }
        // Defensive: a success outcome never reaches observe() as an error.
        return { action: "replan", cause: "unexpected_success_outcome", effectState: "not_applied", note: oc.content.slice(0, 200) };
      }
      // EXEC-F02 (Phase 5C): a TransportError reaching observe() carries the
      // STRUCTURED outcome (status + effectState). Preserve it — do NOT flatten
      // to a string and do NOT let a non-idempotent mutation be retried when
      // the effect is applied/unknown (conservative matrix in the kernel).
      if (error instanceof TransportError) {
        if (error.status === "not_dispatched") {
          // Never reached the device: safe to replan (effectState not_applied).
          return { action: "replan", cause: error.cause, effectState: error.effectState, note: error.message.slice(0, 200) };
        }
        // Dispatched but uncertain: never auto-replay a non-idempotent mutation.
        return { action: "escalate", cause: error.cause, effectState: error.effectState, note: "uncertain effect — do not auto-replay" };
      }
      const msg = String(error);
      // Cancellation (LOOP-F05): an interrupted WAIT is not a cancelled effect.
      // Never auto-replay; escalate so the kernel halts on this cause.
      if ((error as any)?.name === "AbortError" || /aborted|cancel/i.test(msg)) {
        return { action: "escalate", cause: "cancelled", effectState: "unknown", note: "wait interrupted; effect state unknown — do not auto-replay" };
      }
      if ((error as any)?.name === "AuthorizationError" || /authorization denied/i.test(msg)) {
        // AUTH-08: authority unavailable -> no new privileged action.
        return { action: "escalate", cause: "authorization", effectState: "not_applied", note: msg.slice(0, 200) };
      }
      // TRANSPORT-01: uncertain mutations are NOT auto-replayed.
      if (/timeout|ECONNRESET|ETIMEDOUT|socket hang up/i.test(msg)) {
        return { action: "escalate", cause: "network", effectState: "unknown", note: "uncertain effect — do not auto-replay" };
      }
      if (/revalidation failed|fail-closed/i.test(msg)) {
        return { action: "escalate", cause: "budget", note: "payload over budget — halt, no fallback" };
      }
      return { action: "replan", cause: "tool_error", note: msg.slice(0, 200) };
    };

    const decide = (input: { observation?: unknown; error?: { message: string; cause?: string }; step: number }): DecisionAction | { action: "halt"; reason: string } => {
      // REV-A-005 FINAL-A01: every kernel decision carries an explicit reason.
      if (stopReason === "death-loop") return { action: "halt", reason: "death_loop" };
      if (input.error?.cause === "budget") return { action: "halt", reason: "budget_exhausted" };
      if (input.error?.cause === "network") return { action: "halt", reason: "network_failure" };
      if (input.error?.cause === "cancelled") return { action: "halt", reason: "cancelled" };
      if (input.error?.cause === "authorization") return { action: "halt", reason: "authorization_denied" };
      if (text) return { action: "halt", reason: "final_answer" };
      if (turn >= opts.maxTurns) return { action: "halt", reason: "max_turns" };
      // B002-R03 (REV-B-002-05): the SAME durable predicate governs the
      // decision halt — in DMR mode decide() consults the journal-persisted
      // deadline through the kernel, never a private wall-clock comparison.
      const decideOver = opts.durableHook
        ? opts.durableHook.plannerDeadlineExceeded!()
        : Date.now() > opts.deadline;
      if (decideOver) { stopReason = "wall-clock"; return { action: "halt", reason: "wall_clock_deadline" }; }
      // LOOP-F06 (Phase 4): effective recovery — differentiate on the OBSERVATION
      // content. A repeated tool_error on the SAME tool+args signature is a
      // stagnation signal: replan with a different approach instead of blindly
      // continuing. A fresh observation after a successful step continues normally.
      if (input.error?.cause === "tool_error" || input.error?.cause === "tool_business_error") {
        const sig = lastOutcome ? String(lastOutcome.content).slice(0, 80) : "";
        const repeated = sig && lastObservationNote === sig;
        if (repeated) { lastObservationNote = sig; return "replan"; }
        lastObservationNote = sig;
        return "replan";
      }
      // LOOP-F07 (Phase 5): a rejected multi-tool-call batch is surfaced to the
      // planner via the rejection observation (lastObservationNote) and a fresh
      // PLAN is requested. The budget is enforced in buildPlan (halt after
      // MULTI_TOOL_BUDGET rejections). Here we simply continue to a new decision;
      // the "if (text) return halt" above already halts when the budget is spent.
      if (skippedToolCalls > 0) { skippedToolCalls = 0; return "continue"; }
      return "continue";
    };

    const hooks: LoopHooks = {
      plan: async (ctx, lastObservation, signal) => {
        if (text) return { status: "completed", text }; // final answer already produced
        // LOOP-F05/F06: forward the kernel-derived signal and the previous
        // observation into the planner. LOOP-F07: returns a PlanResult.
        return buildPlan(signal, lastObservation);
      },
      act,
      observe,
      decide,
    };

    const ctx: LoopContext = {
      sessionId,
      // B002-F01-R (REV-B-002-07): the loop context carries the BOUND
      // mission id (absent binding => the session id stands).
      decision: { missionId: opts.boundMissionId ?? sessionId, now: new Date().toISOString() },
      budget: { maxTokens: oiState.budget.contextWindow },
      deadline: new Date(opts.deadline).toISOString(),
      signal: opts.combinedSignal,
    };

    // step-05 mandate: "enforce execution bounds (finite budget, deadline,
    // cancellation, recovery, stagnation guard)". The legacy loop's maxTurns may be
    // Infinity; runLoop requires a FINITE integer maxSteps. Cap it: the 30-min
    // deadline (ctx.deadline) still bounds wall-clock, and the death-loop guard
    // bounds repetition. Finite budget is a hard requirement, not a default.
    const finiteMaxSteps = Number.isFinite(opts.maxTurns) ? Math.max(1, Math.floor(opts.maxTurns)) : 1000;
    const result = await runLoop(ctx, hooks, {
      maxSteps: finiteMaxSteps,
      // ALPHA-GOV-P1R-01 (P1-R03): the enriched verified-refusal replan
      // observation is enabled by the SAME authoritative-refusal seam gate
      // (one governed recovery capability: R01 classifies the refusal
      // authoritatively => R03 lets the loop re-plan it with full context).
      // Seam ABSENT => the loop baseline stands byte-identical.
      verifiedRefusalObservations: this.#authorRefusalClass,
      // EXEC-F02b (Phase 5C): the per-invocation execution context. The loop
      // DERIVES a per-action context (this operation's signal) for each act()
      // call, keeping principal/authority/absolute deadline unchanged.
      executionContext: opts.executionContext,
      onStep: (r: LoopStepResult) => {
        loopTurnRef.n = turn;
        opts.onStep?.(r);
      },
    });

    if (result.guard) stopReason = stopReason || result.guard;
    return { text, stopReason: stopReason || "completed", thinkAll };
  }

  /**
   * ACCOUNTING-BC01 (REV-G-001-103 §1): the EXACT unit strings the
   * accounting adapter's estimate() is invoked on for the CURRENT wire
   * payload (mirrors #revalidateOiWire + validateCompleteRequest counting:
   * message content, tool_call name/arguments/id, tool_call_id, tool
   * name/description/parameters JSON, plus the replan-observation unit).
   * The cognitive loop re-prepasses THESE units whenever the payload
   * changed, so the per-identity sha256-per-unit cache makes every
   * subsequent request of the agent loop carry the AUTHORITATIVE provider
   * count (already-counted units are reused, zero duplicate HTTP calls).
   */
  #oiWireCountUnits(oiState: import("./core/authoritative-context.ts").OiRequestState, toolDefs: any[], lastObservation?: unknown): string[] {
    const units: string[] = [];
    for (const m of oiState.liveMessages as any[]) {
      if (typeof m?.content === "string" && m.content.length > 0) units.push(m.content);
      if (Array.isArray(m?.tool_calls)) {
        for (const tc of m.tool_calls) {
          const fn = tc?.function;
          if (fn?.name) units.push(String(fn.name));
          if (fn?.arguments) units.push(String(fn.arguments));
          if (tc?.id) units.push(String(tc.id));
        }
      }
      if (m?.tool_call_id) units.push(String(m.tool_call_id));
    }
    if (lastObservation !== undefined && lastObservation !== null) {
      let obsJson: string;
      try { obsJson = JSON.stringify(lastObservation); } catch { obsJson = String(lastObservation); }
      units.push("[replan-observation] " + obsJson.slice(0, 400));
    }
    for (const t of toolDefs) {
      const fn = t?.function;
      if (fn?.name) units.push(String(fn.name));
      if (fn?.description) units.push(String(fn.description));
      if (fn?.parameters) {
        try { units.push(JSON.stringify(fn.parameters)); } catch { /* non-serializable: the validator's estimate() path degrades honestly */ }
      }
    }
    return units;
  }

  /** Rebuild the wire payload for OI inference (provenance stripped).
   *  Mirrors the legacy revalidateOiPayload(): validates the ACTUAL wire.
   *  LOOP-F06 (Phase 5): when a replan follows a failed observation, the
   *  observation is surfaced to the planner as STRUCTURED DATA in a TOOL-role
   *  message (NOT a system message — a tool result must not gain system
   *  authority), so the replan is informed by what happened, not blind. */
  #revalidateOiWire(oiState: import("./core/authoritative-context.ts").OiRequestState, toolDefs: any[], lastObservation?: unknown): { wire: any[]; validation: import("./core/authoritative-context.ts").RequestValidation } {
    const wire = oiState.liveMessages.map((m) => {
      const out: any = { role: m.role, content: m.content };
      if ((m as any).tool_calls) out.tool_calls = (m as any).tool_calls;
      if ((m as any).tool_call_id) out.tool_call_id = (m as any).tool_call_id;
      return out;
    });
    // LOOP-F06 (Phase 5): surface the previous observation to the planner as
    // NON-PRIVILEGED data WITHOUT inventing a tool call. A tool-role message with
    // tool_call_id:"replan_observation" has NO matching assistant call, so some
    // providers reject the sequence; a system-role message would grant the
    // observation system authority (step-04 trust boundary violation). We use a
    // USER-role message (the planner's own turn input) carrying the observation as
    // STRUCTURED JSON data — the observation informs the planner, it does not
    // instruct the model, and it never fabricates a tool_call_id.
    if (lastObservation !== undefined && lastObservation !== null) {
      let obsJson: string;
      try { obsJson = JSON.stringify(lastObservation); } catch { obsJson = String(lastObservation); }
      wire.push({
        role: "user",
        content: "[replan-observation] " + obsJson.slice(0, 400),
      });
    }
    const validation = validateCompleteRequest(wire as any, toolDefs, oiState.deployment, oiState.budget, oiState.tokenizer);
    if (!validation.valid) {
      throw new Error("OI payload revalidation failed (fail-closed): " + validation.recommendation);
    }
    // C-F01-R2 (REV-C-001-09): expose the validation so the per-inference
    // reservation can bind the EFFECTIVE INPUT+OUTPUT bound (BI-9).
    return { wire, validation };
  }

  /** Inject a message into a live loop (immediate). Returns false if the session is not running. */
  steer(sessionId: string, message: string): boolean {
    if (!this.#activeRuns.has(sessionId)) return false;
    let buf = this.#steerBufs.get(sessionId);
    if (!buf) { buf = []; this.#steerBufs.set(sessionId, buf); }
    buf.push(message);
    this.#opts.broadcast?.("chat.steer", { sessionId });
    return true;
  }
  /** Queue a message to be delivered when the current run finishes. */
  queue(sessionId: string, message: string): boolean {
    let buf = this.#queueBufs.get(sessionId);
    if (!buf) { buf = []; this.#queueBufs.set(sessionId, buf); }
    buf.push(message);
    this.#opts.broadcast?.("chat.queue", { sessionId });
    return true;
  }
  /** Interrupt a running loop (take over). Returns false if not running. */
  interrupt(sessionId: string): boolean {
    const ac = this.#runAbort.get(sessionId);
    if (!ac) return false;
    ac.abort();
    this.#runAbort.delete(sessionId);
    this.#activeRuns.delete(sessionId);
    return true;
  }
  /** Drain queued messages after a run finishes (returns true if a queued message was consumed). */
  drainQueue(sessionId: string): string | null {
    const buf = this.#queueBufs.get(sessionId);
    if (!buf || !buf.length) return null;
    return buf.shift() ?? null;
  }
  /** Register a run (returns generation number). Used by gateway to track live runs. */
  beginRun(sessionId: string, signal: AbortSignal): number {
    const gen = (this.#runGen.get(sessionId) ?? 0) + 1;
    this.#runGen.set(sessionId, gen);
    this.#activeRuns.set(sessionId, gen);
    this.#runAbort.set(sessionId, new AbortController());
    return gen;
  }
  /** End a run; if queued messages remain, returns the first one (caller should re-run). */
  endRun(sessionId: string): string | null {
    this.#activeRuns.delete(sessionId);
    this.#runAbort.delete(sessionId);
    return this.drainQueue(sessionId);
  }
  /** Whether a session has a live run. */
  isBusy(sessionId: string): boolean { return this.#activeRuns.has(sessionId); }
  /** Collect and clear steer buffers for a session (used between turns). */
  takeSteer(sessionId: string): string[] {
    const buf = this.#steerBufs.get(sessionId);
    if (!buf || !buf.length) return [];
    const out = [...buf];
    buf.length = 0;
    return out;
  }
  /** Clear all steer/queue state for a session (cleanup). */
  clearSteer(sessionId: string): void { this.#steerBufs.delete(sessionId); }
  clearQueue(sessionId: string): void { this.#queueBufs.delete(sessionId); }
  async #runProcess(args: any): Promise<unknown> {
    const op = String(args?.op ?? "");
    if (op === "start") {
      if (typeof args.command !== "string") throw new Error("process.start: command required");
      const { openSync } = await import("node:fs");
      const { spawn } = await import("node:child_process");
      const { tmpdir } = await import("node:os");
      const log = tmpdir() + "/oh-proc.log";
      const fd = openSync(log, "a");
      const child = spawn("/bin/sh", ["-c", String(args.command)], { cwd: args.cwd ? String(args.cwd) : undefined, detached: true, stdio: ["ignore", fd, fd] });
      const pid = child.pid ?? -1;
      child.on("error", () => { /* surfaced via status */ });
      this.#procs.set(pid, { child, log: String(log) });
      return { pid, log: String(log), started: true };
    }
    if (op === "status") {
      const p = this.#procs.get(Number(args.pid));
      if (!p) return { running: false, unknown: true, reason: "unknown pid (list known, or start)" };
      const { readFile } = await import("node:fs/promises");
      let tail = "";
      try { tail = (await readFile(p.log, "utf-8")).slice(-2000); } catch { tail = "(no output yet)"; }
      return { running: p.child.exitCode === null, code: p.child.exitCode ?? undefined, tail };
    }
    if (op === "kill") {
      const p = this.#procs.get(Number(args.pid));
      if (!p) return { ok: false, reason: "unknown pid" };
      try { p.child.kill("SIGTERM"); } catch { /* already dead */ }
      return { ok: true };
    }
    if (op === "list") {
      return [...this.#procs.entries()].map(([pid, p]) => ({ pid, running: p.child.exitCode === null }));
    }
    throw new Error("process: unknown op " + op);
  }

  /**
   * Regenerate the last answer: pop back to just before the last user message
   * (it is re-sent through chat(), so the user turn is re-appended once), then run again.
   * Returns null when the session has no user message. `dropped` = entries removed.
   */
  async regenerate(sessionId: string, opts: { effort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"; model?: string; signal?: AbortSignal; sourceDevice?: string; persona?: "core" | "dot"; principalId?: string } = {}): Promise<{ text: string; dropped: number } | null> {
    const s = this.#opts.sessions.get(sessionId);
    if (!s) throw new Error("unknown session: " + sessionId);
    let idx = -1;
    for (let i = s.entries.length - 1; i >= 0; i--) {
      const e = s.entries[i] as any;
      if (e.kind === "chat" && e.data?.role === "user") { idx = i; break; }
    }
    if (idx < 0) return null;
    const message = String(s.entries[idx].data?.text ?? "");
    const dropped = s.entries.length - idx - 1; // entries removed besides the re-sent user message
    while (s.entries.length > idx) this.#opts.sessions.removeLast(sessionId);
    this.#opts.broadcast?.("sessions.changed", { sessionId, regenerated: true, dropped });
    const res = await this.chat(sessionId, message, opts);
    return { text: res.text, dropped };
  }
}
