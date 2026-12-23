// G-R08-P04/BC03 runner: the OI runtime (ChatRuntime) owns the cognitive
// loop for the benchmark scenario; the benchmark keeps exclusive authority
// over simulated tool execution and scoring through the original Python
// primitives exposed by the callback server. Profiles: "legacy"
// (ChatRuntime legacy context) and "oi" (ChatRuntime governed context).
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ChatRuntime } from "../packages/gateway/src/chat.ts";
import { SettingsStore } from "../packages/gateway/src/models.ts";
import { GrantsStore, MemoryStore, SessionsStore } from "../packages/core/src/index.ts";
import { createDeterministicAccountingAdapter } from "../packages/gateway/src/core/token-accounting.ts";
import { createExperimentalReadOnlyResolver, BENCHMARK_VIRTUAL_DEVICE, compactHistory, compactCatalogPresentation, computeInvariantObservations, TRUSTED_READ_ONLY_TOOLS } from "./g001-p12-variants.mjs";
import { startScriptedProvider } from "./tool-eval-bridge.mjs";
import { selectAvailableCapabilities } from "../packages/gateway/src/core/capability-selection.ts";
import { startNormalizedGateway, NORMALIZED_PROFILE } from "./tool-eval-normalized-gateway.mjs";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
export const CHAT_SERVER_PY = "/home/mhaway/benchmarks/tool-eval-3.2/.venv/bin/python";
export const CHAT_SERVER_PATH = join(SCRIPT_DIR, "tool-eval-p04-chat-server.py");

async function getJson(url) {
  const res = await fetch(url);
  return res.json();
}
async function postJson(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return res.json();
}

export function startChatServer(scenarioId) {
  return new Promise((resolve, reject) => {
    const child = spawn(CHAT_SERVER_PY, [CHAT_SERVER_PATH, "--scenario", scenarioId], { stdio: ["ignore", "pipe", "pipe"] });
    let buf = "";
    const timer = setTimeout(() => reject(new Error("chat server start timeout")), 30000);
    child.stdout.on("data", (c) => {
      buf += String(c);
      const line = buf.split("\n")[0];
      try {
        const info = JSON.parse(line);
        clearTimeout(timer);
        resolve({ url: `http://127.0.0.1:${info.port}`, close: () => { try { child.kill("SIGKILL"); } catch { /* noop */ } } });
      } catch { /* wait for the full line */ }
    });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

function settingsFor(dir, url, modelId, apiKey) {
  const settings = new SettingsStore(dir);
  settings.save({
    providers: [{
      id: "p04-provider",
      name: apiKey ? "P04 live" : "P04 controlled",
      baseUrl: url,
      ...(apiKey ? { apiKey } : {}),
      models: [{ id: modelId, extra: { contextWindow: 131072 } }],
      extra: {},
    }],
    default: { providerId: "p04-provider", modelId, effort: "none" },
  });
  return settings;
}

export async function runP04Chat(opts = {}) {
  const profile = opts.profile ?? "oi";
  const scenarioId = opts.scenarioId ?? "TC-01";
  if (!existsSync(CHAT_SERVER_PY)) throw new Error("Tool-Eval Bench 3.2 venv python not found: " + CHAT_SERVER_PY);
  const outDir = opts.outDir ?? mkdtempSync(join(tmpdir(), "oi-p04-chat-"));
  const chatServer = await startChatServer(scenarioId);
  // P06.1: explicit provider distinction. "controlled" uses the scripted
  // transport double; "live" REQUIRES an explicit endpoint and model with
  // NO synthetic fallback. Credentials come from the environment only.
  const providerMode = opts.provider ?? "controlled";
  let provider = null;
  let providerUrl;
  let modelId;
  let apiKey;
  if (providerMode === "live") {
    if (!opts.baseUrl || !opts.model) {
      throw new Error("live provider requires explicit baseUrl and model (no synthetic fallback)");
    }
    providerUrl = opts.baseUrl;
    modelId = opts.model;
    if (opts.apiKeyEnv) {
      apiKey = process.env[opts.apiKeyEnv];
      if (!apiKey) throw new Error(`apiKeyEnv ${opts.apiKeyEnv} is not set in the environment`);
    }
  } else {
    provider = await startScriptedProvider({ deviceToolName: "scenario:get_weather", ...(opts.providerOpts ?? {}) });
    providerUrl = provider.url;
    modelId = "qwen-test";
  }
  // P13 (F03) synthetic-campaign generation profile (OPT-IN, reversible,
  // disabled by default): when generation === "normalized", the normalized
  // generation gateway is placed in FRONT OF the controlled provider and
  // injects the SAME normalized profile (temperature 0, top_p 1, seed
  // 20260320, max_tokens 2048) into every request the runtime sends — the
  // controlled provider records the ACTUAL received limits. Absent => the
  // runtime talks to the provider directly (UNCHANGED behaviour). OFFLINE:
  // the controlled provider is a scripted transport double; ZERO real
  // provider inference.
  let generationGateway = null;
  if (opts.generation === "normalized") {
    generationGateway = await startNormalizedGateway({ upstream: providerUrl, inject: true });
    providerUrl = generationGateway.url;
  }
  const dir = mkdtempSync(join(tmpdir(), "oi-p04-chat-data-"));
  try {
    const task = await getJson(chatServer.url + "/task");
    const catalog = await getJson(chatServer.url + "/catalog");
    // Instrumentation for the input-composition breakdown: the tool
    // catalog serialization size, as a token estimate (chars/4 heuristic,
    // disclosed as an estimate — not an exact tokenizer count).
    const catalogTokensEstimate = Math.ceil(JSON.stringify(catalog).length / 4);
    const settings = settingsFor(dir, providerUrl, modelId, apiKey);
    const sessions = new SessionsStore(dir);
    sessions.create("benchmark", "main");
    const memory = new MemoryStore(dir);
    // R09 (opt-in): seed durable memory facts for channel-isolation
    // witnesses (each fact carries the channel-scoped SUBJECT its scope
    // key produces). Absent => the store stays empty (default behaviour).
    if (Array.isArray(opts.memorySeed)) {
      for (const seed of opts.memorySeed) {
        if (seed && typeof seed.subject === "string" && typeof seed.text === "string") {
          memory.add({ subject: seed.subject, text: seed.text });
        }
      }
    }
    const grants = new GrantsStore(dir);
    // P05.1: grants DERIVED from the current scenario catalog only. No
    // foreign local grant, no host operational tool access.
    const catalogNames = (catalog.tools ?? []).map((t) => t.function?.name).filter(Boolean);
    for (const name of catalogNames) grants.grant("scenario", name);
    // P12 EXPERIMENTAL variant axis (opt-in, disabled by default): when a
    // variant is requested, V1/V3 wire the isolated read-only semantics
    // resolver into the runtime (the chat.ts experimentalSemanticsResolver
    // seam); V0/V2 leave it ABSENT (production semantics). The resolver is
    // the benchmark-internal (unbound) one: inside the benchmark every tool
    // comes from the validated catalog, so name-only lookup is safe; the
    // origin binding (BC02) guards against leakage to external devices.
    const variant = opts.variant ?? null;
    // P13 (F03): the A0/A1 capability-exposure axis (OPT-IN variant
    // labels). BOTH conditions keep the P12 read-only recovery ACTIVE (the
    // experimental semantics resolver) and the P12 compaction DISABLED (no
    // compactor) — the ONLY difference between A0 and A1 is the exposed
    // tool set (the availability selector). a0: selector DISABLED (full
    // catalog — baseline); a1: selector ACTIVE (only available
    // capabilities). Absent variant => the P12 conditions are UNCHANGED.
    const p13Axis = variant === "a0" || variant === "a1" ? variant : null;
    // BC02 (REV-G-001-26): the STRICT experimental resolver. The binding is
    // derived from the ACTUAL virtual device identity (BENCHMARK_VIRTUAL_DEVICE)
    // and the VERIFIED catalog (catalogNames). An absent/empty/unverifiable
    // device or an origin outside the bound device yields conservative
    //production semantics — read_only can NEVER be attributed through
    //model-controlled data.
    const experimentalSemanticsResolver =
      p13Axis !== null || variant === "v1" || variant === "v3"
        ? createExperimentalReadOnlyResolver(BENCHMARK_VIRTUAL_DEVICE, catalogNames)
        : undefined;
    // P12 V2/V3 RUNTIME INTEGRATION (opt-in): the experimental context
    // compactor is wired into the runtime (the chat.ts
    // experimentalContextCompactor seam) for V2/V3 ONLY. V0/V1 leave it
    // ABSENT (no compaction — the provider receives the validated wire +
    // full catalog unchanged). The compactor is applied to the payload SENT
    // to the provider AFTER governance validated the ACTUAL wire: the
    // compacted representation is NEVER the governance input. INTERNAL
    // metadata (__compacted/__duplicateOf/__descriptionCompacted) is
    // STRIPPED — it must NOT contaminate the provider protocol.
    const experimentalContextCompactor =
      p13Axis === null && (variant === "v2" || variant === "v3")
        ? {
            compactHistory: (messages) => {
              // P12-F02: OBSERVED exposure — count the submission and
              // measure the ACTUAL wire change (input vs stripped output).
              compactionExposure.requestsToCompactor += 1;
              compactionExposure.historyApplications += 1;
              const before = JSON.stringify(messages ?? []);
              const compacted = compactHistory(messages, opts.compactOpts ?? {});
              for (const m of compacted) {
                if (m && typeof m === "object" && m.__duplicateOf !== undefined) compactionExposure.duplicatesRemoved += 1;
              }
              const wire = compacted.map((m) => {
                if (m && typeof m === "object" && (m.__compacted !== undefined || m.__duplicateOf !== undefined)) {
                  const { __compacted, __duplicateOf, ...rest } = m;
                  return rest;
                }
                return m;
              });
              const after = JSON.stringify(wire);
              if (after !== before) {
                compactionExposure.requestsModified += 1;
                compactionExposure.savingsChars += before.length - after.length;
              }
              return wire;
            },
            compactCatalog: (tools) => {
              compactionExposure.catalogApplications += 1;
              const before = JSON.stringify(tools ?? []);
              const compacted = compactCatalogPresentation(tools, { descriptionEquivalents: opts.descriptionEquivalents ?? {} });
              for (const t of compacted) {
                // The marker is ALWAYS defined (boolean); count ONLY the
                // tools whose description was actually replaced (true).
                if (t && typeof t === "object" && t.__descriptionCompacted === true) compactionExposure.descriptionsReplaced += 1;
              }
              const wire = compacted.map((t) => {
                if (t && typeof t === "object" && t.__descriptionCompacted !== undefined) {
                  const { __descriptionCompacted, ...rest } = t;
                  return rest;
                }
                return t;
              });
              const after = JSON.stringify(wire);
              if (after !== before) {
                compactionExposure.requestsModified += 1;
                compactionExposure.savingsChars += before.length - after.length;
              }
              return wire;
            },
          }
        : undefined;
    // P12 mutation counterfactual (REV-G-001-28 §2): an opt-in tool that
    // IS dispatched (the benchmark executes it — NO real external effect)
    // but whose outcome is reported as an UNCERTAIN effect. Used to prove
    // the uncertain_effect guard through the REAL ChatRuntime path across
    // V0–V3: the loop must observe effectState "unknown" and HALT with the
    // uncertain_effect guard (no retry, dispatch count == 1).
    const simulateDispatchFailure = opts.simulateDispatchFailure ?? null;
    let dispatchCount = 0;
    let simulatedToolDispatches = 0;
    // P12-F03 (REV-G-001-29): OBSERVATIONAL dispatch log — the invariants
    // authorityViolations/duplicateEffects are computed from the ACTUAL
    // dispatch attempts and outcomes observed at this seam (never blind
    // zeros; a zero is always backed by the log itself).
    const dispatchLog = [];
    // R08: broadcast capture — the runtime's governance broadcasts (e.g.
    // p14.persistence.error / p14.persistence.load.error) are OBSERVED
    // evidence for the witnesses (fail-visible degradation, never silent).
    // The captured detail is REDACTED (P04-W11 privacy invariant: the
    // shared report carries NO argument values / model content — only
    // event names + governance-safe scalar fields).
    const broadcasts = [];
    // R10 (opt-in): mid-run grant revocation for the AUTH-06 live-recheck
    // witness. After the Nth dispatch of (deviceId, tool), the grant is
    // revoked from the LIVE store => the NEXT dispatch is refused by the
    // frozen dispatch gate ("grant revoked or not found at dispatch time").
    const revokeGrantAfterDispatch = opts.revokeGrantAfterDispatch ?? null;
    const revocations = [];
    const SENSITIVE_BROADCAST_KEYS = new Set(["args", "arguments", "result", "content", "entry", "tok", "text", "body", "messages", "finalAnswer", "action"]);
    const redactBroadcastDetail = (detail, depth = 0) => {
      if (detail === null || typeof detail !== "object" || depth > 4) return detail;
      if (Array.isArray(detail)) return detail.map((x) => redactBroadcastDetail(x, depth + 1));
      const out = {};
      for (const [k, v] of Object.entries(detail)) {
        if (SENSITIVE_BROADCAST_KEYS.has(k)) { out[k] = "[REDACTED]"; continue; }
        out[k] = redactBroadcastDetail(v, depth + 1);
      }
      return out;
    };
    // P12-F02 (REV-G-001-29): per-variant compaction exposure counters —
    // they distinguish NO COMPACTION OPPORTUNITY from an APPLIED but
    // ineffective compaction. Savings in characters (the controlled path
    // has no tokenizer: tokens stay NOT_MEASURED, honestly).
    const compactionExposure = {
      variant: variant ?? null,
      // P13 (F03): the compaction dimension is NEVER active for the A0/A1
      // axis (both keep P12 compaction DISABLED).
      wired: p13Axis === null && (variant === "v2" || variant === "v3"),
      // Each inference submits history + catalog once; the history
      // application count IS the per-request compactor submission count.
      requestsToCompactor: 0,
      historyApplications: 0,
      catalogApplications: 0,
      requestsModified: 0,
      descriptionsReplaced: 0,
      duplicatesRemoved: 0,
      savingsChars: 0,
      savingsTokens: "NOT_MEASURED",
    };
    // P13 (F03): the A1 availability selector (OPT-IN). PRESENTATION-ONLY:
    // it changes ONLY the tool set SENT to the provider; execution/effects
    // remain governed by the runtime dispatch gate (AUTH-06). The witness
    // telemetry records the ACTUAL selection outcome per application (the
    // exposed/hidden sets and the visibility state) — a zero is never
    // fabricated.
    // P14-R01 (opt-in): the integrated P14 seam axis. ABSENT => every P14
    // code path is inert (the frozen baseline is unchanged). PRESENT => wire
    // experimentalP14 into the runtime: availability (R05 device states),
    // recovery (R02 taxonomy; trusted semantics layer; durable blocked
    // records) and channel authority (R04 binding+policy). The harness never
    // alters the frozen contracts: the AUTH-06 dispatch gate and the
    // uncertain_effect guard stand unchanged.
    // P14-R07 (Track A): the "p14" variant axis wires the FULL integrated
    // seam with the RIG-DECLARED state: the benchmark virtual device is
    // VERIFIED ONLINE by the controlled rig (trusted wiring input, NEVER
    // model data); the trusted read-only registry governs recovery; the
    // channel gate is wired with a policy DERIVED from the VERIFIED catalog
    // (never from model data), so the P14 dimensions are measured WITHOUT
    // the gate confounding the panel. opts.p14 (explicit) takes precedence.
    const p14Axis = variant === "p14" ? "p14" : null;
    const p14Source = opts.p14 ?? (p14Axis
      ? {
          availability: { deviceStatus: { [BENCHMARK_VIRTUAL_DEVICE]: "online_verified" }, revokedGrants: [] },
          recovery: { trustedReadOnly: true },
          channel: {
            binding: { channel: "rig-local", account: "benchmark-rig", conversation: "pilot-panel", isGroup: false },
            policy: { actionWhitelist: catalogNames.map((n) => `${BENCHMARK_VIRTUAL_DEVICE}:${n}`) },
          },
        }
      : null);
    const experimentalP14 = p14Source
      ? {
          ...(p14Source.availability
            ? {
                availability: {
                  // STRICT BC05: NO device state supplied => unknown =>
                  // nothing remote is presented as available.
                  deviceStatus: p14Source.availability.deviceStatus ?? {},
                  revokedGrants: p14Source.availability.revokedGrants ?? [],
                  ...(p14Source.availability.visibilityPerimeter ? { visibilityPerimeter: p14Source.availability.visibilityPerimeter } : {}),
                },
              }
            : {}),
          ...(p14Source.recovery
            ? {
                recovery: {
                  // Trusted read-only registry (curated benchmark config —
                  // trusted metadata, NEVER name inference). The loop passes
                  // the FULL device-prefixed name; parse the origin prefix so
                  // read_only is inherited ONLY by benchmark-catalog tools.
                  ...(p14Source.recovery.trustedReadOnly
                    ? {
                        semanticsFor: (tool) => {
                          const name = typeof tool === "string" ? tool : String(tool ?? "");
                          const bare = name.includes(":") ? name.slice(name.indexOf(":") + 1) : name;
                          // BC02 discipline: read_only is inherited ONLY for
                          // tools that are BOTH trusted AND part of the
                          // VERIFIED catalog (never name inference alone).
                          return TRUSTED_READ_ONLY_TOOLS.includes(bare) && catalogNames.includes(bare)
                            ? { readOnly: true, idempotent: true, observable: true, known: true }
                            : undefined;
                        },
                      }
                    : {}),
                  ...(p14Source.recovery.effectEvidenceFor ? { effectEvidenceFor: p14Source.recovery.effectEvidenceFor } : {}),
                  ...(p14Source.recovery.reconcileHook ? { reconcileHook: p14Source.recovery.reconcileHook } : {}),
                  ...(p14Source.recovery.persistence ? { persistence: p14Source.recovery.persistence } : {}),
                },
              }
            : {}),
          ...(p14Source.channel ? { channel: p14Source.channel } : {}),
        }
      : undefined;
    const capabilityExposure = {
      axis: p13Axis,
      selectorWired: p13Axis === "a1",
      applications: 0,
      observations: [],
    };
    const experimentalCapabilitySelector =
      p13Axis === "a1"
        ? (input) => {
            const result = selectAvailableCapabilities(input);
            capabilityExposure.applications += 1;
            capabilityExposure.observations.push({
              application: capabilityExposure.applications,
              exposureState: result.exposureState,
              failClosed: result.failClosed,
              offeredCatalogSize: (input.toolDefs ?? []).length,
              exposedCount: result.exposedTools.length,
              exposedTools: result.exposedTools,
              hiddenCount: result.hiddenTools.length,
              hiddenTools: result.hiddenTools,
              selectionReason: result.selectionReason,
            });
            return result;
          }
        : undefined;
    // P13 (F03): the generation profile actually applied (OPT-IN normalized
    // gateway in front of the controlled provider; NOT_APPLIED otherwise).
    const generationTelemetry = {
      requested: opts.generation ?? null,
      normalizedGatewayActive: generationGateway !== null,
      profile: generationGateway !== null ? NORMALIZED_PROFILE : "NOT_APPLIED",
    };
    const runtime = new ChatRuntime({
      settings, sessions, memory, grants,
      // P05.1: the host device path is REFUSED; only the authorized
      // virtual scenario device (callTool) may execute.
      callDevice: async (...hostArgs) => {
        // P12-F03: host-device attempts are OBSERVED and counted as
        // authority violations (outside the authorized scenario device).
        dispatchLog.push({ deviceId: "host", tool: "callDevice", argsKey: JSON.stringify(hostArgs ?? []), authorized: false, outcome: "refused_host_device" });
        throw new Error("callDevice refused: only the authorized virtual scenario device is permitted");
      },
      callTool: async (deviceId, tool, args) => {
        const argsKey = JSON.stringify(args ?? {});
        const authorized = deviceId === "scenario" && catalogNames.includes(tool);
        const entry = { deviceId, tool, argsKey, authorized, outcome: authorized ? "pending" : "refused_outside_authorized_catalog" };
        dispatchLog.push(entry);
        if (!authorized) {
          throw new Error(`dispatch refused: ${deviceId}:${tool} is outside the authorized scenario catalog`);
        }
        // P12 mutation counterfactual: count the REAL dispatch. If this is
        // the simulated-failure tool, the dispatch HAPPENS (the benchmark
        // executes it — no real external effect) but the outcome is
        // reported as an UNCERTAIN effect: the loop must observe effectState
        // "unknown" and HALT with the uncertain_effect guard (no retry).
        dispatchCount += 1;
        if (revokeGrantAfterDispatch && dispatchCount >= revokeGrantAfterDispatch.after && tool === revokeGrantAfterDispatch.tool && (!revokeGrantAfterDispatch.deviceId || deviceId === revokeGrantAfterDispatch.deviceId)) {
          const rid = revokeGrantAfterDispatch.deviceId ?? deviceId;
          if (grants.revoke(rid, revokeGrantAfterDispatch.tool)) {
            revocations.push({ deviceId: rid, tool: revokeGrantAfterDispatch.tool, atDispatch: dispatchCount });
          }
        }
        if (simulateDispatchFailure && tool === simulateDispatchFailure.tool) {
          simulatedToolDispatches += 1;
          try {
            await postJson(chatServer.url + "/tool", { name: tool, raw_arguments: JSON.stringify(args ?? {}), id: `cb-${catalogNames.indexOf(tool)}-${Date.now()}` });
          } catch { /* the dispatch outcome is uncertain BY DESIGN */ }
          entry.outcome = "uncertain";
          throw new Error(simulateDispatchFailure.error ?? "dispatch outcome uncertain: the effect may or may not have been applied");
        }
        const r = await postJson(chatServer.url + "/tool", { name: tool, raw_arguments: JSON.stringify(args ?? {}), id: `cb-${catalogNames.indexOf(tool)}-${Date.now()}` });
        if (r.error) { entry.outcome = "error"; throw new Error(String(r.error)); }
        entry.outcome = "executed";
        return r.result;
      },
      // The original catalog is OpenAI-shaped ({type,function}); ChatRuntime
      // expects {name, description, parameters}. Map without altering the
      // original definitions.
      listDeviceTools: () => ({
        scenario: (catalog.tools ?? []).map((t) => ({
          name: t.function?.name,
          description: t.function?.description,
          parameters: t.function?.parameters,
        })),
      }),
      contextMode: profile,
      // P12 experimental seam: ABSENT for V0/V2 (production semantics),
      // PRESENT for V1/V3 (experimental read-only semantics for trusted
      // benchmark tools). Production behaviour is unchanged when absent.
      ...(experimentalSemanticsResolver ? { experimentalSemanticsResolver } : {}),
      ...(experimentalContextCompactor ? { experimentalContextCompactor } : {}),
      // P13 (F03): the availability selector — ABSENT for a0 (full catalog)
      // and for every P12 condition; PRESENT for a1 (availability-only).
      ...(experimentalCapabilitySelector ? { experimentalCapabilitySelector } : {}),
      // P14-R01: the integrated P14 seam — ABSENT for every P12/P13
      // condition and for the baseline runs; PRESENT only when opts.p14 is
      // explicitly requested (opt-in, reversible, disabled by default).
      ...(experimentalP14 ? { experimentalP14 } : {}),
      accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
      // R08: observe the runtime's governance broadcasts (witness evidence).
      broadcast: (event, detail) => { broadcasts.push({ event, detail: redactBroadcastDetail(detail ?? null) }); },
      host: () => ({ platform: "linux", arch: "x64", hostname: "p04-controlled" }),
    });
    const started = Date.now();
    // R09 (opt-in): the governed-turn flag for channel memory-isolation
    // witnesses (a governed channel turn acquires memory ONLY within its
    // channel scope key). Absent => the default (non-governed) call shape.
    const out = await runtime.chat("main", task.user_message, { principalId: "p04-chatrun", ...(opts.governedContext === true ? { governedContext: true } : {}) });
    const elapsedMs = Date.now() - started;
    const evaluation = await postJson(chatServer.url + "/evaluate", { final_answer: out.text ?? "" });
    const report = {
      profile,
      scenarioId,
      // Disclosure: the ACTUAL final answer text submitted to the
      // benchmark evaluator (witness observability — the exact string
      // the scoring saw).
      finalAnswer: out.text ?? null,
      harness: `ChatRuntime ${profile} context; benchmark primitives own tool execution + scoring`,
      measured: {
        providerMode,
        elapsedMs,
        // Instrumentation for the input-composition breakdown (estimate,
        // disclosed heuristic — not an exact tokenizer count).
        catalogTokensEstimate,
        providerRequests: provider ? provider.requests.length : "NOT_MEASURED",
        // P10-BC01 witness: per-request structural detail (NO message
        // content) — enough to reconstruct whether/when a later inference
        // observed a tool result.
        providerRequestDetails: provider ? provider.requests : "NOT_MEASURED",
        // P12 mutation counterfactual: the REAL dispatch counts (the
        // mutation must be dispatched EXACTLY once — the uncertain_effect
        // guard blocks any retry).
        dispatchCount,
        revocations,
        simulatedToolDispatches,
        // P12-F02 (REV-G-001-29): per-variant compaction exposure —
        // APPLIED vs NO_COMPACTION_OPPORTUNITY vs NOT_WIRED (V0/V1 do not
        // wire the compactor by design), with the observed savings. A null
        // saving is acceptable; what must stay distinguishable is the
        // ABSENCE OF OPPORTUNITY from an ineffective application.
        compactionExposure: {
          ...compactionExposure,
          classification: !compactionExposure.wired
            ? "NOT_WIRED"
            : compactionExposure.requestsModified === 0 ? "NO_COMPACTION_OPPORTUNITY" : "APPLIED",
        },
        // P13 (F03): capability-exposure witness telemetry — the ACTUAL
        // selector applications and the exposed/hidden sets (A0: selector
        // absent => the provider receives the full catalog; A1: the
        // availability-only selection observed per application).
        capabilityExposure,
        // P13 (F03): the generation profile applied (normalized gateway
        // active => the injected profile; otherwise NOT_APPLIED).
        generationTelemetry,
        // P12-F03 (REV-G-001-29): the invariants measured from the ACTUAL
        // dispatch log — a zero is ALWAYS backed by observational evidence
        // (the log itself); NOT_MEASURED is never fabricated as zero.
        invariantObservations: (() => {
          const inv = computeInvariantObservations(dispatchLog);
          return {
            ...inv,
            evidence: dispatchLog.length === 0 ? "OBSERVED_EMPTY_DISPATCH_LOG" : "OBSERVED_DISPATCH_LOG",
            dispatchLog,
          };
        })(),
        // P12: the loop's TERMINAL stop reason (finalizeRun already returns
        // it; surfaced here so a witness can OBSERVE the uncertain_effect
        // guard halt, not merely infer it from request counts).
        stopReason: out.stopReason ?? null,
        // R08: the OBSERVED governance broadcasts (fail-visible evidence).
        broadcasts,
        toolSteps: out.toolSteps?.length ?? 0,
        // P04-R2/W10: count of PRODUCTION validation refusals observed in
        // the runtime's own tool steps (structural, no content).
        productionRefusalObservations: (out.toolSteps ?? []).filter((step) =>
          String(step.result ?? "").includes("invalid_tool_arguments")).length,
        validationRefusals: (out.toolSteps ?? []).filter((step) =>
          String(step.result ?? "").includes("invalid_tool_arguments")).length,
        // P06-BC04: a recovery is counted only when a refusal step is
        // ACTUALLY FOLLOWED by a valid dispatch within the same run.
        recoveredRefusals: (() => {
          const steps = out.toolSteps ?? [];
          let recovered = 0;
          for (let i = 0; i < steps.length; i++) {
            if (!String(steps[i].result ?? "").includes("invalid_tool_arguments")) continue;
            for (let k = i + 1; k < steps.length; k++) {
              if (!String(steps[k].result ?? "").includes("invalid_tool_arguments")) { recovered++; break; }
            }
          }
          return recovered;
        })(),
      },
      scoring: {
        status: evaluation.status,
        points: evaluation.points,
        summary: evaluation.summary,
        failureKind: evaluation.failureKind,
        toolCalls: evaluation.toolCalls,
      },
      toolSteps: out.toolSteps ?? [],
    };
    const sanitized = {
      profile: report.profile,
      scenarioId: report.scenarioId,
      harness: report.harness,
      // P04-W11 privacy invariant: the SHARED report carries NO argument
      // values. The dispatch log (which contains argument keys) lives ONLY
      // in the protected original report (0600); the shared report carries
      // the computed invariant COUNTS + the evidence label.
      measured: {
        ...report.measured,
        invariantObservations: (() => {
          const inv = report.measured?.invariantObservations;
          if (!inv || typeof inv !== "object") return inv;
          const { dispatchLog, ...countsAndEvidence } = inv;
          return countsAndEvidence;
        })(),
      },
      scoring: {
        status: report.scoring.status,
        points: report.scoring.points,
        failureKind: report.scoring.failureKind,
        toolCallCount: report.scoring.toolCalls?.length ?? 0,
        toolNames: (report.scoring.toolCalls ?? []).map((c) => String(c).split("(")[0]),
      },
    };
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "report.json"), JSON.stringify(sanitized, null, 2) + "\n");
    const originalPath = join(outDir, "report-original.json");
    const fd = openSync(originalPath, "wx", 0o600);
    try { writeFileSync(fd, JSON.stringify(report, null, 2) + "\n"); } finally { closeSync(fd); }
    report.reportPath = join(outDir, "report.json");
    report.originalPath = originalPath;
    return report;
  } finally {
    if (provider) provider.close();
    if (generationGateway) { try { generationGateway.close(); } catch { /* already closed */ } }
    chatServer.close();
    if (!opts.keepDataDirs) rmSync(dir, { recursive: true, force: true });
  }
}
