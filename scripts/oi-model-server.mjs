// Governed model relay for the Tool-Eval execution bridge (G-R08-P03).
//
// The relay exposes an OpenAI-compatible /v1/chat/completions endpoint and
// forwards benchmark chat-completion requests to the controlled provider.
//
//   mode "oi"     — every turn crosses the governed admission path: an
//                   explicit GrantsStore authority check (fail-closed refusal
//                   when the principal holds no grant), governedAt/provenance
//                   recording, deterministic token accounting, a real
//                   SessionsStore audit entry, and a sanitized trace.
//   mode "legacy" — the SAME transport is used WITHOUT governance. This is a
//                   comparison baseline for the controlled benchmark; it is
//                   NOT a production surface.
//
// Tool calls are relayed VERBATIM. The harness NEVER executes benchmark
// tools: the benchmark owns tool execution exactly once (its own scenario
// handle_tool_call). Generation limits are forwarded unchanged in every mode.
//
// DISCLOSED DOUBLES: the upstream provider is a scripted transport double.
// Token counts produced by the deterministic accounting adapter are
// estimates, never exact provider counts. No success evidence is manufactured.

import { createServer } from "node:http";
import { GrantsStore, SessionsStore, MemoryStore } from "../packages/core/src/index.ts";
import { chatOnceStream } from "../packages/gateway/src/models.ts";
import { createDeterministicAccountingAdapter } from "../packages/gateway/src/core/token-accounting.ts";

const GENERATION_KEYS_EXCLUDED = new Set([
  "messages", "model", "stream", "tools", "tool_choice",
]);

function generationLimitsOf(body) {
  const limits = {};
  for (const key of ["temperature", "top_p", "max_tokens", "max_completion_tokens", "seed", "n", "stop", "presence_penalty", "frequency_penalty"]) {
    if (body[key] !== undefined) limits[key] = body[key];
  }
  return limits;
}

function extraParamsOf(body) {
  const extra = {};
  for (const [key, value] of Object.entries(body ?? {})) {
    if (!GENERATION_KEYS_EXCLUDED.has(key) && value !== undefined) extra[key] = value;
  }
  return extra;
}

function sseChunks(message) {
  const chunks = [];
  const toolCalls = message.tool_calls ?? [];
  if (toolCalls.length) {
    chunks.push({ choices: [{ delta: { tool_calls: toolCalls.map((tc, index) => ({
      index, id: tc.id ?? `call_${index}`, type: "function",
      function: { name: tc.function?.name ?? "", arguments: tc.function?.arguments ?? "{}" },
    })) } }] });
    chunks.push({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
  } else {
    chunks.push({ choices: [{ delta: { content: message.content ?? "" } }] });
    chunks.push({ choices: [{ delta: {}, finish_reason: "stop" }] });
  }
  return chunks;
}

/**
 * Start the relay server.
 *
 * @param opts.mode         "oi" | "legacy"
 * @param opts.providerUrl  base URL of the controlled provider (…/v1)
 * @param opts.dataDir      per-run data directory (real stores, isolated)
 * @param opts.principal    authenticated principal identity for the run
 * @param opts.runId        stable run identity recorded in traces/sessions
 */
export async function startModelServer(opts) {
  const mode = opts.mode;
  if (mode !== "oi" && mode !== "legacy") throw new Error("mode must be oi or legacy");
  const dataDir = opts.dataDir;
  const principal = opts.principal ?? "bridge-operator";
  const runId = opts.runId ?? `bridge-${Date.now()}`;
  const grants = new GrantsStore(dataDir);
  const sessions = new SessionsStore(dataDir);
  const memory = new MemoryStore(dataDir);
  const session = sessions.create(`tool-eval bridge ${mode}`, `bridge-${mode}`);
  const accounting = createDeterministicAccountingAdapter("calibrated", "bridge-accounting");
  const traces = [];
  let seq = 0;

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += String(chunk); });
    req.on("end", async () => {
      const path = (req.url ?? "/").replace(/\?.*$/, "");
      if (req.method === "GET" && /\/v1\/models\/?$/.test(path)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "bridge-model" }] }));
        return;
      }
      if (req.method !== "POST" || !/\/v1\/chat\/completions\/?$/.test(path)) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      let body;
      try { body = JSON.parse(raw); } catch {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "malformed request body", type: "invalid_request" } }));
        return;
      }
      const started = Date.now();
      seq += 1;
      const governedAt = Date.now();
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const tools = Array.isArray(body.tools) ? body.tools : [];
      const clientStream = body.stream === true;

      // Governed admission (oi mode only): fail-closed on missing authority.
      if (mode === "oi") {
        const admitted = grants.check("local", "inference");
        if (!admitted) {
          traces.push({
            seq, governedAt, mode, principalId: principal, decision: "denied",
            reason: "no inference grant for principal", latencyMs: Date.now() - started,
          });
          res.writeHead(403, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "admission denied: principal lacks the inference grant", type: "admission_denied" } }));
          return;
        }
      }

      let forwarded;
      try {
        forwarded = await chatOnceStream({
          baseUrl: opts.providerUrl,
          model: body.model,
          messages,
          tools: tools.length ? tools : undefined,
          extra: extraParamsOf(body),
        });
      } catch (err) {
        traces.push({
          seq, governedAt, mode, principalId: principal,
          decision: mode === "oi" ? "admitted" : "forwarded",
          outcome: "transport_error", error: String(err instanceof Error ? err.message : err).slice(0, 200),
          latencyMs: Date.now() - started,
        });
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "relay transport error", type: "relay_error" } }));
        return;
      }

      const message = forwarded?.choices?.[0]?.message ?? { content: "" };
      const toolCalls = message.tool_calls ?? [];
      const estimatedInputTokens = mode === "oi" ? accounting.estimate(JSON.stringify(messages)) : undefined;
      const trace = {
        seq, governedAt, mode, principalId: principal, runId,
        decision: mode === "oi" ? "admitted" : "forwarded",
        outcome: toolCalls.length ? "tool_call" : "content",
        model: body.model,
        messageCount: messages.length,
        toolCount: tools.length,
        hasToolResult: messages.some((m) => m.role === "tool"),
        ...(estimatedInputTokens !== undefined ? { estimatedInputTokens } : {}),
        generationLimits: generationLimitsOf(body),
        responseToolNames: toolCalls.map((tc) => tc.function?.name),
        responseContentChars: String(message.content ?? "").length,
        latencyMs: Date.now() - started,
      };
      traces.push(trace);
      // Real store audit entry — sanitized metadata only, never content.
      try {
        sessions.append(session.id, {
          ts: Date.now(), from: "bridge", kind: "chat",
          data: { seq, decision: trace.decision, outcome: trace.outcome, toolNames: trace.responseToolNames, estimatedInputTokens },
        });
      } catch { /* session audit is best-effort; the trace is authoritative */ }

      if (clientStream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const chunk of sseChunks(message)) res.write("data: " + JSON.stringify(chunk) + "\n\n");
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        choices: [{
          message: { role: "assistant", content: message.content ?? "", ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
          finish_reason: toolCalls.length ? "tool_calls" : "stop",
        }],
      }));
    });
  });
  await new Promise((resolve) => server.listen(opts.port ?? 0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    port,
    mode,
    principal,
    traces,
    stop: () => {
      try { server.closeAllConnections(); } catch { /* noop */ }
      try { server.close(); } catch { /* noop */ }
    },
  };
}
