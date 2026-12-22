// G-R08-P06 isolated local OpenAI-compatible endpoint used ONLY to verify
// the live wiring of the campaign runner without touching any real model
// service. Disclosed double: it answers the scenario task by calling the
// first weather-like tool offered with a fixed valid argument and then a
// final answer; it is NOT a benchmark result and must never be presented
// as one. Real inference requires the authorized Spark endpoint.
import { createServer } from "node:http";

const MODEL_ID = process.env.STUB_MODEL_ID ?? "stub-model";

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text).length / 4));
}

export function startStubEndpoint(modelId = MODEL_ID, opts = {}) {
  const requireAuth = opts.requireAuth === true;
  const server = createServer((req, res) => {
    if (requireAuth && !req.headers.authorization) {
      const body = JSON.stringify({ error: "unauthorized" });
      res.writeHead(401, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    let body = "";
    req.on("data", (c) => { body += String(c); });
    req.on("end", () => {
      const send = (obj, code = 200) => {
        const payload = JSON.stringify(obj);
        res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
        res.end(payload);
      };
      const url = new URL(req.url, "http://localhost");
      // Accept both /v1/... and bare ... (the OI provider client appends
      // /chat/completions directly to the base URL).
      const path = url.pathname.replace(/^\/v1/, "");
      if (req.method === "GET" && path === "/models") {
        send({ object: "list", data: [{ id: modelId, object: "model" }] });
        return;
      }
      if (req.method === "POST" && path === "/chat/completions") {
        let parsed;
        try { parsed = JSON.parse(body || "{}"); } catch { send({ error: "bad_json" }, 400); return; }
        const messages = parsed.messages ?? [];
        const tools = parsed.tools ?? [];
        const hasToolResult = messages.some((m) => m.role === "tool");
        const promptTokens = estimateTokens(JSON.stringify(messages));
        const completionTokens = 24;
        const usage = { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens };
        const finishAndSend = (message) => {
          const completion = { index: 0, message, finish_reason: message.tool_calls ? "tool_calls" : "stop" };
          if (parsed.stream) {
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: message.content ? { content: message.content } : {}, finish_reason: null }] })}\n\n`);
            if (message.tool_calls) {
              res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: message.tool_calls }, finish_reason: "tool_calls" }] })}\n\n`);
            }
            res.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
            res.write("data: [DONE]\n\n");
            res.end();
          } else {
            send({ id: "stub-" + Date.now(), object: "chat.completion", model: modelId, choices: [completion], usage });
          }
        };
        if (tools.length > 0 && !hasToolResult) {
          const weatherTool = tools.find((t) => /weather/i.test(t.function?.name ?? ""));
          if (weatherTool) {
            const name = weatherTool.function.name;
            finishAndSend({
              role: "assistant",
              content: "",
              tool_calls: [{ id: "call_stub_1", type: "function", function: { name, arguments: JSON.stringify({ location: "Berlin" }) } }],
            });
            return;
          }
        }
        finishAndSend({ role: "assistant", content: "Berlin is currently 8°C and overcast." });
        return;
      }
      send({ error: "not_found" }, 404);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({ url: `http://127.0.0.1:${port}`, modelId, close: () => server.close() });
    });
  });
}

if (process.argv[1] && process.argv[1].endsWith("tool-eval-stub-endpoint.mjs")) {
  const stub = await startStubEndpoint();
  process.stdout.write(JSON.stringify({ url: stub.url, modelId: stub.modelId }) + "\n");
  // keep alive
  setInterval(() => {}, 1000);
}
