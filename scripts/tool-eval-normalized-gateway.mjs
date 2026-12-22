// G-R08-P07/P06-BC03 — normalized generation gateway (benchmark-side
// instrumentation, disclosed).
//
// The gateway sits in front of the live endpoint and applies the SAME
// normalized generation profile to EVERY request, independently of the
// sending mode (RAW via the original CLI, LEGACY/OI via ChatRuntime). It
// also captures, per request:
//   - the generation limits the sender actually transmitted (F4-style
//     capture, unmodified),
//   - the effective normalized parameters after injection,
//   - time-to-first-byte and provider-reported usage when present.
// GET /capture exposes the capture log for parity evidence. The OI
// runtime and the benchmark CLI are never modified.
import { createServer } from "node:http";

export const NORMALIZED_PROFILE = { temperature: 0, top_p: 1, seed: 20260320, max_tokens: 2048 };
// Reasoning effort parity is NOT APPLIED: it is not universally supported
// by both senders; injecting it into an endpoint that rejects unknown
// parameters would corrupt the comparison. Documented, not fabricated.
const GENERATION_KEYS = ["temperature", "top_p", "max_tokens", "max_completion_tokens", "seed", "n", "stop", "presence_penalty", "frequency_penalty"];

function limitsOf(body) {
  const limits = {};
  for (const key of GENERATION_KEYS) if (body[key] !== undefined) limits[key] = body[key];
  return limits;
}

export function startNormalizedGateway(opts = {}) {
  // The gateway appends /v1/... paths itself; a trailing /v1 in the
  // upstream URL is normalized away so both "...:PORT" and "...:PORT/v1"
  // work as the upstream base.
  const upstream = String(opts.upstream ?? "").replace(/\/+$/, "").replace(/\/v1$/, "");
  const profile = opts.inject === false ? null : (opts.profile ?? NORMALIZED_PROFILE);
  // Credentials are provided in-process (or via the environment for the
  // standalone mode); they are NEVER written to reports, state files or
  // visible process arguments.
  const apiKey = opts.apiKey ?? process.env.OI_BENCH_API_KEY ?? undefined;
  const authHeaders = apiKey ? { authorization: "Bearer " + apiKey } : {};
  const captures = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname.replace(/^\/v1/, "");
    const sendJson = (obj, code = 200) => {
      const payload = JSON.stringify(obj);
      res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
      res.end(payload);
    };
    if (req.method === "GET" && path === "/capture") {
      sendJson({ captures });
      return;
    }
    if (req.method === "GET" && path === "/models") {
      try {
        const r = await fetch(upstream + "/v1/models", { headers: authHeaders });
        const text = await r.text();
        res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" });
        res.end(text);
      } catch (err) {
        sendJson({ ok: false, error: String(err instanceof Error ? err.message : err).slice(0, 200) }, 502);
      }
      return;
    }
    if (req.method === "POST" && path === "/chat/completions") {
      let body = "";
      req.on("data", (c) => { body += String(c); });
      req.on("end", async () => {
        let parsed;
        try { parsed = JSON.parse(body || "{}"); } catch { sendJson({ error: "bad_json" }, 400); return; }
        const sentLimits = limitsOf(parsed);
        // Apply the normalized profile uniformly (inject/override) when
        // injection is enabled; otherwise a pure auth proxy.
        const effective = { ...parsed };
        if (profile) for (const [k, v] of Object.entries(profile)) effective[k] = v;
        // Uniform instrumentation: token usage observability on streaming
        // responses for EVERY sender (identical across modes; vLLM
        // requires stream_options.include_usage to emit usage in-stream).
        if (effective.stream === true && !effective.stream_options) {
          effective.stream_options = { include_usage: true };
        }
        const effectiveLimits = limitsOf(effective);
        const started = Date.now();
        // P07-BC03: distinguish the first byte, the first content token and
        // the first tool-call delta; NOT_MEASURED when not observable.
        let durationMs = null;
        let timeToFirstByteMs = null;
        let timeToFirstContentTokenMs = null;
        let timeToFirstToolCallMs = null;
        let bodyMs = null;
        let usage = null;
        let finishReason = null;
        let reasoningTokens = null;
        try {
          const upstreamRes = await fetch(upstream + "/v1/chat/completions", {
            method: "POST",
            headers: { "content-type": "application/json", ...authHeaders },
            body: JSON.stringify(effective),
          });
          const contentType = upstreamRes.headers.get("content-type") ?? "";
          if (contentType.includes("text/event-stream")) {
            res.writeHead(upstreamRes.status, { "content-type": "text/event-stream" });
            const reader = upstreamRes.body.getReader();
            const dec = new TextDecoder();
            let buf = "";
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (timeToFirstByteMs === null) timeToFirstByteMs = Date.now() - started;
              res.write(Buffer.from(value));
              buf += dec.decode(value, { stream: true });
              let nl;
              while ((nl = buf.indexOf("\n")) >= 0) {
                const line = buf.slice(0, nl).trim();
                buf = buf.slice(nl + 1);
                if (!line.startsWith("data:")) continue;
                const data = line.slice(5).trim();
                if (data === "[DONE]") continue;
                try {
                  const j = JSON.parse(data);
                  if (j.usage) usage = j.usage;
                  const fr = j.choices?.[0]?.finish_reason;
                  if (fr) finishReason = fr;
                  const rt = j.usage?.completion_tokens_details?.reasoning_tokens;
                  if (typeof rt === "number") reasoningTokens = rt;
                  const delta = j.choices?.[0]?.delta ?? {};
                  if (timeToFirstContentTokenMs === null && typeof delta.content === "string" && delta.content) {
                    timeToFirstContentTokenMs = Date.now() - started;
                  }
                  if (timeToFirstToolCallMs === null && Array.isArray(delta.tool_calls) && delta.tool_calls.length) {
                    timeToFirstToolCallMs = Date.now() - started;
                  }
                } catch { /* ignore partial */ }
              }
            }
            durationMs = Date.now() - started;
            res.end();
          } else {
            const text = await upstreamRes.text();
            // Non-streaming: the time measured after the COMPLETE body is
            // received is NOT a directly observable TTFT; it is recorded
            // separately (bodyMs) and EXCLUDED from TTFT comparisons.
            bodyMs = Date.now() - started;
            durationMs = bodyMs;
            try {
              const j = JSON.parse(text);
              usage = j.usage ?? null;
              finishReason = j.choices?.[0]?.finish_reason ?? null;
              const rt = j.usage?.completion_tokens_details?.reasoning_tokens;
              if (typeof rt === "number") reasoningTokens = rt;
            } catch { /* ignore */ }
            res.writeHead(upstreamRes.status, { "content-type": contentType || "application/json" });
            res.end(text);
          }
        } catch (err) {
          sendJson({ error: String(err instanceof Error ? err.message : err).slice(0, 200) }, 502);
        }
        captures.push({
          at: new Date().toISOString(),
          sentLimits,
          effectiveLimits,
          // Reasoning effort parity is NOT guaranteed; the effort actually
          // transmitted is recorded so any difference stays visible.
          reasoningEffort: parsed.reasoning_effort ?? null,
          timeToFirstByteMs,
          timeToFirstContentTokenMs,
          timeToFirstToolCallMs,
          // Non-streaming body timing: documented, excluded from TTFT.
          bodyMs,
          durationMs,
          finishReason,
          reasoningTokens,
          usage: usage ? { prompt_tokens: usage.prompt_tokens ?? null, completion_tokens: usage.completion_tokens ?? null } : null,
        });
      });
      return;
    }
    sendJson({ error: "not_found" }, 404);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close(), captures });
    });
  });
}

if (process.argv[1] && process.argv[1].endsWith("tool-eval-normalized-gateway.mjs")) {
  const upstream = process.argv[2];
  if (!upstream) { console.error("usage: tool-eval-normalized-gateway.mjs <upstream-url>  (API key via OI_BENCH_API_KEY env, never argv)"); process.exit(2); }
  const gw = await startNormalizedGateway({ upstream });
  process.stdout.write(JSON.stringify({ url: gw.url }) + "\n");
  setInterval(() => {}, 1000);
}
