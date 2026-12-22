// Test-only generation proxy: applies parameters before forwarding inference
// requests and records both native and normalized provider payloads.
import { createServer } from "node:http";

export async function generationProxy(backendUrl: string, normalize: (body: any) => any) {
  const requests: Array<{ path: string; nativeBody: any; normalizedBody: any }> = [];
  const srv = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += String(chunk); });
    req.on("end", async () => {
      try {
        const path = req.url ?? "/";
        let body: any = null;
        if (raw) body = JSON.parse(raw);
        const isInference = /\/chat\/completions\/?$/.test(path.replace(/\?.*$/, ""));
        const normalized = isInference ? normalize(body) : body;
        if (isInference) requests.push({ path, nativeBody: body, normalizedBody: normalized, inference: isInference });
        const backendBase = backendUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
        const response = await fetch(backendBase + path, {
          method: req.method,
          headers: { "content-type": "application/json" },
          body: raw ? JSON.stringify(normalized) : undefined,
        });
        res.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "application/json" });
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch (err) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      }
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const address = srv.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/v1`, requests,
    close: () => { try { srv.closeAllConnections(); } catch { /* noop */ } try { srv.close(); } catch { /* noop */ } },
  };
}
