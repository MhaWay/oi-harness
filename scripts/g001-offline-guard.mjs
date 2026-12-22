// G-R08-P10-BC02 — Offline analysis guard.
//
// The accidental-run incident (forensics doc §8) showed that an offline
// introspection reached the live inference endpoint through a benchmark
// module's import side effect. This module provides:
//
//   1. installOfflineGuard() — wraps globalThis.fetch and node:http /
//      node:https request so ANY request to a configured inference
//      endpoint is BLOCKED, COUNTED and raised as OfflineGuardError.
//      Offline analysis runs under the guard; the witness proves zero
//      provider requests and that the guard actually blocks.
//   2. extractBenchmarkCatalogFileOnly() — the safe replacement for the
//      introspection that caused the incident: the benchmark catalog and
//      scenario definitions are read as FILES (fs only). Benchmark
//      modules are NEVER imported (their import side effects start the
//      benchmark CLI against an auto-discovered endpoint).
//
// No import-time side effects: importing this module changes nothing.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import http from "node:http";
import https from "node:https";

export class OfflineGuardError extends Error {
  constructor(message) {
    super(message);
    this.name = "OfflineGuardError";
  }
}

const DEFAULT_ENDPOINTS = ["http://127.0.0.1:8000", "http://localhost:8000"];

function normalize(url) {
  try {
    const u = new URL(String(url));
    return `${u.protocol}//${u.host}`;
  } catch {
    return String(url);
  }
}

/**
 * Installs the guard over fetch + node:http/https. Returns a handle:
 * { count(), restore(), blockedEndpoints }. Requests to the guarded
 * endpoints throw OfflineGuardError and increment the counter; every
 * other request passes through untouched.
 */
export function installOfflineGuard({ endpoints = DEFAULT_ENDPOINTS } = {}) {
  const normalized = endpoints.map(normalize);
  let count = 0;
  const blocked = [];
  const isBlocked = (target) => {
    const n = normalize(target);
    return normalized.some((e) => n === e || n.startsWith(e + "/"));
  };
  const originalFetch = globalThis.fetch;
  const originalHttpRequest = http.request;
  const originalHttpsRequest = https.request;
  globalThis.fetch = function guardedFetch(input, init) {
    const url = typeof input === "string" ? input : (input?.url ?? String(input));
    if (isBlocked(url)) {
      count += 1;
      blocked.push(normalize(url));
      throw new OfflineGuardError(`offline guard: request to inference endpoint ${normalize(url)} BLOCKED (offline analysis must not reach the provider)`);
    }
    return originalFetch.call(globalThis, input, init);
  };
  const wrapNode = (original, scheme) => function guardedRequest(...args) {
    let target;
    if (typeof args[0] === "string" || args[0] instanceof URL) {
      target = args[0];
    } else if (args[0] && typeof args[0] === "object") {
      const host = args[0].host ?? args[0].hostname ?? "localhost";
      const port = args[0].port ? `:${args[0].port}` : "";
      target = `${scheme}//${host}${port}${args[0].path ?? "/"}`;
    }
    if (target !== undefined && isBlocked(target)) {
      count += 1;
      blocked.push(normalize(target));
      throw new OfflineGuardError(`offline guard: request to inference endpoint ${normalize(target)} BLOCKED (offline analysis must not reach the provider)`);
    }
    return original.apply(this, args);
  };
  http.request = wrapNode(originalHttpRequest, "http:");
  https.request = wrapNode(originalHttpsRequest, "https:");
  return {
    count: () => count,
    blockedEndpoints: () => [...blocked],
    restore() {
      globalThis.fetch = originalFetch;
      http.request = originalHttpRequest;
      https.request = originalHttpsRequest;
    },
  };
}

/**
 * FILE-ONLY benchmark introspection — the safe replacement for the
 * import-based introspection that caused the accidental run. Reads the
 * benchmark package as FILES (never imports a benchmark module):
 *   - the toolscale catalog JSON (pure data),
 *   - the UNIVERSAL_TOOLS definition presence in domain/tools.py (text),
 *   - the scenario definition files (directory listing).
 * Returns a structured description; performs ZERO network I/O.
 */
export function extractBenchmarkCatalogFileOnly(sitePackagesDir) {
  const pkg = join(sitePackagesDir, "tool_eval_bench");
  if (!existsSync(pkg)) {
    return { available: false, reason: "benchmark package not found: " + pkg };
  }
  const result = { available: true, packageDir: pkg };
  const catalogJson = join(pkg, "plugins", "toolscale", "catalog", "v1.json");
  if (existsSync(catalogJson)) {
    try {
      const catalog = JSON.parse(readFileSync(catalogJson, "utf-8"));
      result.toolscaleCatalog = {
        source: catalogJson,
        version: catalog.version ?? null,
        domains: Array.isArray(catalog.domains) ? catalog.domains.length : null,
      };
    } catch (err) {
      result.toolscaleCatalog = { source: catalogJson, error: String(err) };
    }
  }
  const toolsPy = join(pkg, "domain", "tools.py");
  if (existsSync(toolsPy)) {
    const text = readFileSync(toolsPy, "utf-8");
    result.universalTools = {
      source: toolsPy,
      defined: /UNIVERSAL_TOOLS\s*[:=]/.test(text),
      definitionChars: text.length,
    };
  }
  const scenariosDir = join(pkg, "evals", "scenarios");
  if (existsSync(scenariosDir)) {
    try {
      result.scenarioFiles = readdirSync(scenariosDir).filter((f) => f.endsWith(".py")).length;
    } catch {
      result.scenarioFiles = null;
    }
  }
  return result;
}
