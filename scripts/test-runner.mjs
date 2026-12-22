#!/usr/bin/env node
/** G-S06/G-R03/G-R04: explicit, isolated, reproducible Node test runner. */
import { spawn, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { finished } from "node:stream/promises";
import { createServer } from "node:net";
import { createWriteStream, existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, "..");
export const CATEGORIES = Object.freeze(["unit", "integration", "fault", "benchmark", "live", "e2e"]);
export const DEFAULT_CATEGORIES = Object.freeze(["unit", "integration", "fault", "benchmark", "e2e"]);
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TAIL_CHARS = 16_000;
const USAGE = `Usage: node scripts/test-runner.mjs [options]

  --category <unit|integration|fault|live|e2e|all>  Select categories (repeatable/comma-separated).
  --suite <id-or-path>                             Select suites (repeatable/comma-separated).
  --live                                           Select only live suites (explicit opt-in).
  --include-live                                   Include live suites in the selection.
  --manifest <path>                                Use another explicit JSON manifest.
  --output <directory>                             Write report.json and per-suite logs here.
  --run-id <id>                                    Stable report/environment identifier.
  --timeout <ms>                                   Override every suite timeout.
  --concurrency <n>                                Parallel suites (default 1; fixed ports serial).
  --list                                           List selected entries and exit.
  --json                                           Emit JSON report/list on stdout.
  --help                                           Show this help.

Exit codes: 0 all passed; 1 test/run failure; 2 usage/manifest error;
124 at least one timeout. Live smoke requires an explicit live option.
`;

function usageError(message) {
  const error = new Error(message);
  error.exitCode = 2;
  return error;
}
function positiveInteger(value, flag) {
  if (!/^\d+$/.test(String(value)) || Number(value) < 1) throw usageError(`${flag} requires a positive integer`);
  return Number(value);
}
function takeValue(argv, index, flag, inline) {
  if (inline !== undefined) return { value: inline, next: index };
  if (index + 1 >= argv.length) throw usageError(`${flag} requires a value`);
  return { value: argv[index + 1], next: index + 1 };
}

export function parseArgs(argv = []) {
  const options = { categories: [], suites: [], list: false, json: false, help: false,
    live: false, includeLive: false, manifest: null, output: null, runId: null,
    timeout: null, concurrency: 1 };
  const valueFlags = new Set(["--category", "--suite", "--manifest", "--output", "--run-id", "--timeout", "--concurrency"]);
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    if (arg === "--") continue; // pnpm argument separator
    let inline;
    if (arg.startsWith("--") && arg.includes("=")) {
      const split = arg.indexOf("=");
      inline = arg.slice(split + 1);
      arg = arg.slice(0, split);
    }
    if (valueFlags.has(arg)) {
      const taken = takeValue(argv, i, arg, inline);
      const value = taken.value;
      i = taken.next;
      if (arg === "--category") options.categories.push(...value.split(",").map((v) => v.trim()).filter(Boolean));
      if (arg === "--suite") options.suites.push(...value.split(",").map((v) => v.trim()).filter(Boolean));
      if (arg === "--manifest") options.manifest = value;
      if (arg === "--output") options.output = value;
      if (arg === "--run-id") options.runId = value;
      if (arg === "--timeout") options.timeout = positiveInteger(value, arg);
      if (arg === "--concurrency") options.concurrency = positiveInteger(value, arg);
      continue;
    }
    if (inline !== undefined) throw usageError(`${arg} does not take a value`);
    if (arg === "--list") options.list = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--live") options.live = true;
    else if (arg === "--include-live") options.includeLive = true;
    else throw usageError(`unknown option: ${arg}`);
  }
  for (const category of options.categories) {
    if (category !== "all" && !CATEGORIES.includes(category)) throw usageError(`unknown category: ${category}`);
  }
  if (options.runId !== null && !/^[A-Za-z0-9._-]+$/.test(options.runId)) {
    throw usageError("--run-id may contain only letters, digits, dot, underscore and hyphen");
  }
  return options;
}

function normalizePath(path) { return String(path).replaceAll("\\", "/").replace(/^\.\//, ""); }
function safeRelative(path) {
  const normalized = normalizePath(path);
  if (!normalized || isAbsolute(normalized) || normalized.split("/").includes("..")) {
    throw usageError(`suite path must be repository-relative and safe: ${path}`);
  }
  return normalized;
}

export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw usageError("manifest must be an object");
  if (manifest.schemaVersion !== 1) throw usageError("manifest schemaVersion must be 1");
  if (!Array.isArray(manifest.suites) || manifest.suites.length === 0) throw usageError("manifest.suites must be non-empty");
  const ids = new Set();
  const paths = new Set();
  for (const suite of manifest.suites) {
    if (!suite || typeof suite !== "object") throw usageError("each suite must be an object");
    if (typeof suite.id !== "string" || !/^[A-Za-z0-9._-]+$/.test(suite.id)) throw usageError(`invalid suite id: ${suite.id}`);
    if (ids.has(suite.id)) throw usageError(`duplicate suite id: ${suite.id}`);
    ids.add(suite.id);
    suite.path = safeRelative(suite.path);
    if (paths.has(suite.path)) throw usageError(`duplicate suite path: ${suite.path}`);
    paths.add(suite.path);
    if (!CATEGORIES.includes(suite.category)) throw usageError(`invalid category for ${suite.id}: ${suite.category}`);
    if (suite.timeoutMs !== undefined) positiveInteger(suite.timeoutMs, `timeoutMs for ${suite.id}`);
    if (suite.portPolicy !== undefined && !["fixed", "dynamic"].includes(suite.portPolicy)) throw usageError(`invalid portPolicy for ${suite.id}`);
    if (suite.isolation !== undefined && suite.isolation !== "temp-dir") throw usageError(`unsupported isolation for ${suite.id}`);
    if (suite.env !== undefined) {
      if (!suite.env || typeof suite.env !== "object" || Array.isArray(suite.env)) throw usageError(`env for ${suite.id} must be an object`);
      for (const [key, value] of Object.entries(suite.env)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== "string") throw usageError(`invalid env entry for ${suite.id}: ${key}`);
      }
    }
  }
  const defaults = manifest.defaultCategories ?? DEFAULT_CATEGORIES;
  if (!Array.isArray(defaults) || defaults.length === 0 || defaults.some((c) => !CATEGORIES.includes(c) || c === "live")) {
    throw usageError("defaultCategories must be non-empty and cannot include live");
  }
  return manifest;
}

export async function loadManifest(manifestPath) {
  const absolutePath = resolve(manifestPath);
  let raw;
  try { raw = await readFile(absolutePath, "utf8"); }
  catch (error) { throw usageError(`cannot read manifest ${absolutePath}: ${error.message}`); }
  let manifest;
  try { manifest = JSON.parse(raw); } catch (error) { throw usageError(`invalid JSON manifest ${absolutePath}: ${error.message}`); }
  validateManifest(manifest);
  return { manifest, path: absolutePath, sha256: createHash("sha256").update(raw).digest("hex") };
}

function categoriesFor(options, manifest) {
  let categories;
  if (options.live) {
    if (options.categories.some((c) => c !== "live" && c !== "all")) throw usageError("--live cannot be combined with a non-live category");
    categories = ["live"];
  } else if (options.categories.length) {
    categories = options.categories.includes("all")
      ? [...new Set([...(manifest.defaultCategories ?? DEFAULT_CATEGORIES), ...options.categories.filter((c) => c !== "all")])]
      : [...new Set(options.categories)];
  } else categories = [...(manifest.defaultCategories ?? DEFAULT_CATEGORIES)];
  if (options.includeLive && !categories.includes("live")) categories.push("live");
  return categories;
}

export function selectSuites(manifest, options) {
  const categories = categoriesFor(options, manifest);
  const explicitLive = options.live || options.includeLive || categories.includes("live");
  let selected;
  if (options.suites.length) {
    const requested = new Set(options.suites.map(normalizePath));
    const byId = new Map(manifest.suites.map((suite) => [suite.id, suite]));
    const unknown = options.suites.filter((request) => !byId.has(request) && !manifest.suites.some((suite) => suite.path === normalizePath(request)));
    if (unknown.length) throw usageError(`unknown suite(s): ${unknown.join(", ")}`);
    selected = manifest.suites.filter((suite) => requested.has(suite.id) || requested.has(suite.path));
    if (options.live) selected = selected.filter((suite) => suite.category === "live");
    if (selected.some((suite) => suite.category === "live") && !explicitLive) throw usageError("live-smoke requires --category live, --live, or --include-live");
  } else selected = manifest.suites.filter((suite) => categories.includes(suite.category));
  if (!selected.length) throw usageError("no suites selected");
  return selected;
}

export async function allocatePort() {
  const server = createServer();
  server.unref();
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("could not allocate an ephemeral TCP port");
  const port = address.port;
  await new Promise((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()));
  return port;
}
async function allocatePorts(count) {
  const ports = [];
  while (ports.length < count) {
    const port = await allocatePort();
    if (!ports.includes(port)) ports.push(port);
  }
  return ports;
}
function safeId(value) { return String(value).replace(/[^A-Za-z0-9._-]/g, "_"); }
function makeRunId() { return new Date().toISOString().replace(/[:.]/g, "-") + `-${process.pid}`; }
function appendTail(current, chunk) { return (current + chunk.toString()).slice(-MAX_TAIL_CHARS); }
function parseTap(text) {
  const summary = {};
  for (const key of ["tests", "pass", "fail", "skipped", "todo", "cancelled"]) {
    const matches = [...text.matchAll(new RegExp(`^# ${key} (\\d+)\\r?$`, "gm"))];
    if (matches.length) summary[key] = Number(matches.at(-1)[1]);
  }
  return summary;
}
function signalTree(child, signal) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    if (signal === "SIGKILL") {
      const taskkill = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      taskkill.on("error", () => {});
    } else { try { child.kill(signal); } catch { /* exited */ } }
    return;
  }
  try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* exited */ } }
}
async function processSnapshot(pid) {
  if (!pid) return { error: "child pid unavailable" };
  if (process.platform === "win32") {
    try {
      const { stdout } = await execFileAsync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV"]);
      return { command: `tasklist /FI PID eq ${pid} /FO CSV`, snapshot: stdout };
    } catch (error) { return { error: error.message }; }
  }
  try {
    const { stdout } = await execFileAsync("ps", ["-eo", "pid=,ppid=,stat=,etime=,args="]);
    const rows = stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
      const match = line.match(/^(\d+)\s+(\d+)\s+(.*)$/);
      return match ? { pid: Number(match[1]), ppid: Number(match[2]), text: line } : null;
    }).filter(Boolean);
    const wanted = new Set([pid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const row of rows) if (wanted.has(row.ppid) && !wanted.has(row.pid)) { wanted.add(row.pid); changed = true; }
    }
    return { command: "ps child process tree", snapshot: rows.filter((row) => wanted.has(row.pid)).map((row) => row.text).join("\n") };
  } catch (error) { return { error: error.message }; }
}

async function executeChild({ suite, env, suiteDir, timeoutMs }) {
  const stdoutPath = join(suiteDir, "stdout.log");
  const stderrPath = join(suiteDir, "stderr.log");
  const stdoutStream = createWriteStream(stdoutPath);
  const stderrStream = createWriteStream(stderrPath);
  const stdoutDone = finished(stdoutStream);
  const stderrDone = finished(stderrStream);
  let stdoutTail = "";
  let stderrTail = "";
  const args = ["--experimental-strip-types", "--no-warnings", "--test", "--test-force-exit", "--test-reporter=tap", join(REPO_ROOT, ...suite.path.split("/"))];
  const child = spawn(process.execPath, args, { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  child.stdout.on("data", (chunk) => { stdoutTail = appendTail(stdoutTail, chunk); });
  child.stderr.on("data", (chunk) => { stderrTail = appendTail(stderrTail, chunk); });
  child.stdout.pipe(stdoutStream);
  child.stderr.pipe(stderrStream);
  let timedOut = false;
  let spawnError = null;
  let completed = false;
  let resolveClose;
  let timeoutTimer;
  let killTimer;
  let hardTimer;
  let snapshotPromise = null;
  const closePromise = new Promise((resolvePromise) => { resolveClose = resolvePromise; });
  const finish = (result) => {
    if (completed) return;
    completed = true;
    clearTimeout(timeoutTimer); clearTimeout(killTimer); clearTimeout(hardTimer);
    resolveClose(result);
  };
  child.once("error", (error) => { spawnError = error; });
  child.once("close", (code, signal) => finish({ code, signal }));
  timeoutTimer = setTimeout(() => {
    timedOut = true;
    snapshotPromise = processSnapshot(child.pid);
    signalTree(child, "SIGTERM");
    killTimer = setTimeout(() => signalTree(child, "SIGKILL"), 2_000);
    hardTimer = setTimeout(() => { signalTree(child, "SIGKILL"); finish({ code: null, signal: "SIGKILL", forced: true }); }, 5_000);
  }, timeoutMs);
  const closeResult = await closePromise;
  await Promise.allSettled([stdoutDone, stderrDone]);
  const snapshot = timedOut ? await snapshotPromise : null;
  if (timedOut) {
    const diagnostic = [`suite: ${suite.id}`, `timeoutMs: ${timeoutMs}`, `pid: ${child.pid ?? "unknown"}`,
      `forcedClose: ${Boolean(closeResult.forced)}`, "", "PROCESS TREE", snapshot?.snapshot || snapshot?.error || "unavailable",
      "", "STDOUT TAIL", stdoutTail, "", "STDERR TAIL", stderrTail, ""].join("\n");
    await writeFile(join(suiteDir, "hang.txt"), diagnostic, "utf8");
  }
  return { ...closeResult, timedOut, spawnError: spawnError?.message ?? null,
    stdoutPath, stderrPath, stdoutTail, stderrTail, snapshot };
}

export async function runSuite(suite, context) {
  // Reproducibility (P03-R3): a suite may declare an external prerequisite
  // (e.g. the Tool-Eval Bench 3.2 CLI). When it is absent the suite is
  // reported as prerequisite_missing — never as a false success.
  const prereq = suite.prerequisite;
  if (prereq?.binary && !existsSync(prereq.binary)) {
    return {
      id: suite.id, path: suite.path, category: suite.category,
      status: "prerequisite_missing", exitCode: null, signal: null, timedOut: false,
      spawnError: null, durationMs: 0, startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(), timeoutMs: suite.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      isolation: null, ports: null, environment: null, command: null, summary: null,
      prerequisite: prereq,
    };
  }
  const suiteDir = join(context.runDir, "suites", safeId(suite.id));
  const tmpDir = join(suiteDir, "tmp");
  const dataDir = join(suiteDir, "data");
  await mkdir(tmpDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  const portPolicy = suite.portPolicy ?? "fixed";
  const ports = portPolicy === "dynamic" ? await allocatePorts(1) : [];
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("OI_TEST_")) delete env[key];
  Object.assign(env, suite.env ?? {});
  Object.assign(env, { TMPDIR: tmpDir, TMP: tmpDir, TEMP: tmpDir,
    OI_TEST_RUN_ID: context.runId, OI_TEST_SUITE_ID: suite.id, OI_TEST_SUITE_PATH: suite.path,
    OI_TEST_SUITE_RUN_ID: `${context.runId}-${suite.id}`, OI_TEST_TMPDIR: tmpDir,
    OI_TEST_DATA_DIR: dataDir, OI_TEST_ISOLATION: "temp-dir", OI_TEST_PORT_POLICY: portPolicy });
  if (ports.length) {
    env.OI_TEST_PORT = String(ports[0]); env.OI_TEST_PORT_BASE = String(ports[0]); env.OI_TEST_PORTS = JSON.stringify(ports);
  }
  const timeoutMs = context.timeoutOverride ?? suite.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const startedAt = new Date().toISOString();
  const started = process.hrtime.bigint();
  let execution;
  try { execution = await executeChild({ suite, env, suiteDir, timeoutMs }); }
  catch (error) {
    execution = { code: null, signal: null, timedOut: false, spawnError: error.message,
      stdoutPath: join(suiteDir, "stdout.log"), stderrPath: join(suiteDir, "stderr.log"), stdoutTail: "", stderrTail: "", snapshot: null };
  }
  const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
  let tap = "";
  try { tap = await readFile(execution.stdoutPath, "utf8"); } catch { /* spawn failure */ }
  const status = execution.timedOut ? "timeout" : execution.spawnError ? "error" : execution.code === 0 ? "passed" : "failed";
  const result = { id: suite.id, path: suite.path, category: suite.category, status,
    exitCode: execution.code, signal: execution.signal, timedOut: execution.timedOut, spawnError: execution.spawnError,
    durationMs: Math.round(durationMs * 100) / 100, startedAt, finishedAt: new Date().toISOString(), timeoutMs,
    isolation: { policy: "temp-dir", tmpDir, dataDir }, ports: { policy: portPolicy, allocated: ports },
    environment: { OI_TEST_RUN_ID: env.OI_TEST_RUN_ID, OI_TEST_SUITE_ID: env.OI_TEST_SUITE_ID,
      OI_TEST_SUITE_RUN_ID: env.OI_TEST_SUITE_RUN_ID, OI_TEST_TMPDIR: env.OI_TEST_TMPDIR,
      OI_TEST_DATA_DIR: env.OI_TEST_DATA_DIR, OI_TEST_PORT: env.OI_TEST_PORT ?? null },
    command: [process.execPath, "--experimental-strip-types", "--no-warnings", "--test", "--test-force-exit", "--test-reporter=tap", suite.path],
    summary: parseTap(tap),
    logs: { stdout: relative(context.runDir, execution.stdoutPath), stderr: relative(context.runDir, execution.stderrPath),
      hang: execution.timedOut ? relative(context.runDir, join(suiteDir, "hang.txt")) : null },
    diagnostics: execution.timedOut ? { type: "timeout", timeoutMs, processSnapshot: execution.snapshot,
      stdoutTail: execution.stdoutTail, stderrTail: execution.stderrTail } : undefined };
  await writeFile(join(suiteDir, "result.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
  return result;
}

async function safeRunSuite(suite, context) {
  try { return await runSuite(suite, context); }
  catch (error) {
    const result = { id: suite.id, path: suite.path, category: suite.category, status: "error", exitCode: null,
      signal: null, timedOut: false, spawnError: error.message, durationMs: 0,
      startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
      timeoutMs: context.timeoutOverride ?? suite.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      isolation: { policy: "temp-dir" }, ports: { policy: suite.portPolicy ?? "fixed", allocated: [] }, summary: {}, logs: {},
      diagnostics: { type: "runner-error", message: error.stack || error.message } };
    const suiteDir = join(context.runDir, "suites", safeId(suite.id));
    await mkdir(suiteDir, { recursive: true });
    await writeFile(join(suiteDir, "result.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
    return result;
  }
}
async function runWithConcurrency(suites, context) {
  const results = new Array(suites.length);
  let next = 0;
  let fixedTail = Promise.resolve();
  const worker = async () => {
    while (next < suites.length) {
      const index = next++;
      const suite = suites[index];
      if (context.concurrency > 1 && (suite.portPolicy ?? "fixed") === "fixed") {
        const previous = fixedTail;
        let release;
        fixedTail = new Promise((resolveRelease) => { release = resolveRelease; });
        await previous;
        try { results[index] = await safeRunSuite(suite, context); } finally { release(); }
      } else results[index] = await safeRunSuite(suite, context);
    }
  };
  await Promise.all(Array.from({ length: Math.min(context.concurrency, suites.length) }, worker));
  return results;
}
function summarize(results) {
  const summary = { suites: results.length, passed: 0, failed: 0, timeout: 0, error: 0, prerequisiteMissing: 0 };
  for (const result of results) {
    if (result.status === "passed") summary.passed++;
    else if (result.status === "failed") summary.failed++;
    else if (result.status === "timeout") summary.timeout++;
    else if (result.status === "prerequisite_missing") summary.prerequisiteMissing++;
    else summary.error++;
  }
  return summary;
}

async function assertClassifiedTests(manifest) {
  const classified = new Set(manifest.suites.map((suite) => normalizePath(suite.path)));
  const missing = [];
  for (const root of ["packages/core/test", "packages/gateway/test"]) {
    const entries = await readdir(join(REPO_ROOT, root), { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".test.ts")) continue;
      const path = normalizePath(relative(REPO_ROOT, join(REPO_ROOT, root, entry.name)));
      if (!classified.has(path)) missing.push(path);
    }
  }
  if (missing.length) {
    throw usageError(`unclassified test file(s): ${missing.sort().join(", ")}. Add an explicit suite and category to the manifest.`);
  }
}

export async function runManifest(options) {
  const manifestInfo = await loadManifest(options.manifest ?? join(REPO_ROOT, "scripts", "g001-test-manifest.json"));
  await assertClassifiedTests(manifestInfo.manifest);
  const selected = selectSuites(manifestInfo.manifest, options);
  if (options.list) return { list: selected, manifest: manifestInfo };
  const outputRoot = options.output ? resolve(options.output) : await mkdtemp(join(tmpdir(), "o-harness-g001-report-"));
  await mkdir(outputRoot, { recursive: true });
  // Every invocation gets its own report directory, even when callers reuse
  // the same output root for concurrent runs.
  const outputDir = await mkdtemp(join(outputRoot, "run-"));
  const runId = options.runId ?? makeRunId();
  const context = { runDir: outputDir, runId, concurrency: options.concurrency, timeoutOverride: options.timeout };
  const startedAt = new Date().toISOString();
  const results = await runWithConcurrency(selected, context);
  const summary = summarize(results);
  const exitCode = summary.timeout ? 124 : (summary.failed + summary.error + summary.prerequisiteMissing ? 1 : 0);
  const categories = categoriesFor(options, manifestInfo.manifest);
  const report = { schemaVersion: 1, runner: "g001-runner", runId, startedAt, finishedAt: new Date().toISOString(),
    repository: REPO_ROOT, node: { version: process.version, platform: process.platform, arch: process.arch },
    manifest: { path: manifestInfo.path, sha256: manifestInfo.sha256 },
    selection: { categories, includeLive: options.includeLive || options.live || categories.includes("live"),
      suites: selected.map((suite) => ({ id: suite.id, path: suite.path, category: suite.category })) },
    summary, exitCode, suites: results };
  await writeFile(join(outputDir, "report.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  return { report, outputDir, manifest: manifestInfo };
}
function printList(list, json) {
  if (json) console.log(JSON.stringify(list, null, 2));
  else for (const suite of list) console.log(`${suite.id}\t${suite.category}\t${suite.path}`);
}
export async function main(argv = process.argv.slice(2)) {
  let options;
  try { options = parseArgs(argv); } catch (error) { console.error(`g001-runner: ${error.message}`); process.exitCode = error.exitCode ?? 2; return; }
  if (options.help) { console.log(USAGE); return; }
  try {
    const outcome = await runManifest(options);
    if (options.list) { printList(outcome.list, options.json); return; }
    const { report, outputDir } = outcome;
    if (options.json) console.log(JSON.stringify(report, null, 2));
    else {
      for (const suite of report.suites) console.log(`[${suite.status}] ${suite.id} (${suite.category}) exit=${suite.exitCode ?? "null"} duration=${suite.durationMs}ms`);
      console.log(`Summary: ${JSON.stringify(report.summary)}`);
      console.log(`Report: ${join(outputDir, "report.json")}`);
    }
    process.exitCode = report.exitCode;
  } catch (error) { console.error(`g001-runner: ${error.message}`); process.exitCode = error.exitCode ?? 2; }
}
const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) await main();
