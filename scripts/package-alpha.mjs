#!/usr/bin/env node
// OI Alpha — portable package builder (WC15).
//
// Builds a SELF-CONTAINED, bootable OI Alpha package for a target platform.
// The tester extracts it and runs the launcher — NO system Node, pnpm or
// TypeScript installation and NO JSON editing:
//
//   node scripts/package-alpha.mjs --platform linux-arm64
//   node scripts/package-alpha.mjs --platform linux-x64
//   node scripts/package-alpha.mjs --platform win-x64
//
// Design (validated by the boot witness on linux-arm64 / DGX Spark):
//   * Workspace SOURCES live under app/packages/ (NOT under node_modules):
//     Node's --experimental-strip-types REFUSES to strip types for files
//     under node_modules (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING).
//   * On LINUX, app/node_modules/@o-harness/<name> are RELATIVE SYMLINKS to
//     ../../packages/<name>. Node resolves the symlink to its realpath
//     (outside node_modules) so type-stripping applies — the SAME mechanism
//     the pnpm workspace relies on. tar preserves symlinks.
//   * On WINDOWS, POSIX symlinks do not survive extraction, so the package
//     stores NO @o-harness links; oi.bat / oi-doctor.bat create directory
//     JUNCTIONS at runtime (no admin rights needed) before starting.
//   * The external runtime deps (ws, qrcode-generator — both zero-dep) are
//     copied as REAL directories (plain JS; fine under node_modules).
//   * The Node runtime (>= 23.6) is bundled: the host binary for the native
//     platform, the official nodejs.org binary for a cross platform.
//   * REV-G-001-88 addenda: VERSION manifest (version + source commit),
//     SHA-256 checksum beside every archive, orderly-shutdown launcher
//     (the CLI performs a governed stop on SIGINT/SIGTERM), data dir
//     (~/.o-harness) separate from the installation (config survives
//     updates), exportable diagnostics with secret redaction (oi-doctor),
//     tester quickstart (README-ALPHA.md).
import {
  cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync, chmodSync,
  existsSync, readdirSync, statSync, copyFileSync, readFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NODE_VERSION = "24.23.0"; // >= 23.6 required for --experimental-strip-types
const ALPHA_VERSION = "0.1.0-alpha.1";

const PLATFORMS = {
  "linux-arm64": { kind: "linux", arch: "arm64", nodeDir: `node-v${NODE_VERSION}-linux-arm64`, archive: "tar.gz" },
  "linux-x64": { kind: "linux", arch: "x64", nodeDir: `node-v${NODE_VERSION}-linux-x64`, archive: "tar.gz" },
  "win-x64": { kind: "win", arch: "x64", nodeDir: `node-v${NODE_VERSION}-win-x64`, archive: "zip" },
};
const WORKSPACE = [
  ["packages/core", "core"],
  ["packages/protocol", "protocol"],
  ["plugins/device-local", "plugin-local"],
  ["packages/gateway", "gateway"],
  ["packages/cli", "cli"],
];
const EXTERNAL_DEPS = ["ws", "qrcode-generator"];

function parseArgs(argv) {
  const out = { platform: null, outDir: join(REPO, "dist") };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--platform") out.platform = argv[++i];
    else if (a === "--out") out.outDir = resolve(argv[++i]);
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

function copySource(src, dest) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src)) {
    if (entry === "node_modules" || entry.endsWith(".test.ts")) continue;
    const s = join(src, entry);
    const d = join(dest, entry);
    if (statSync(s).isDirectory()) copySource(s, d);
    else copyFileSync(s, d);
  }
}

// Stage the self-contained app tree. platform.kind decides the @o-harness
// resolution mechanism (linux symlinks vs windows runtime junctions).
function stageApp(appDir, kind) {
  const packagesDir = join(appDir, "packages");
  const nmDir = join(appDir, "node_modules");
  const ohDir = join(nmDir, "@o-harness");
  mkdirSync(packagesDir, { recursive: true });
  mkdirSync(ohDir, { recursive: true });
  for (const [srcRel, name] of WORKSPACE) {
    copySource(join(REPO, srcRel), join(packagesDir, name));
    if (kind === "linux") {
      const link = join(ohDir, name);
      if (existsSync(link)) rmSync(link, { recursive: true, force: true });
      symlinkSync(join("..", "..", "packages", name), link, "junction");
    }
    // windows: NO stored links — the launchers create junctions at runtime.
  }
  for (const dep of EXTERNAL_DEPS) {
    // pnpm keeps workspace deps inside each package's node_modules (symlinks
    // into the .pnpm store); dereference the copy so the package is real files.
    const candidates = [
      join(REPO, "node_modules", dep),
      join(REPO, "packages", "cli", "node_modules", dep),
      join(REPO, "packages", "gateway", "node_modules", dep),
    ];
    const src = candidates.find((c) => existsSync(c));
    if (!src) throw new Error(`external dep '${dep}' not found — run 'pnpm install' first`);
    const dest = join(nmDir, dep);
    rmSync(dest, { recursive: true, force: true });
    cpSync(src, dest, { recursive: true, dereference: true });
  }
}

// Acquire the Node runtime binary into runtimeDir. Native platform => copy
// the host binary; cross platform => download the official nodejs.org build.
function nodeRuntime(runtimeDir, platform) {
  const spec = PLATFORMS[platform];
  mkdirSync(runtimeDir, { recursive: true });
  const native = process.platform === "linux" && process.arch === spec.arch && spec.kind === "linux";
  if (native) {
    const dest = join(runtimeDir, "node");
    copyFileSync(process.execPath, dest);
    chmodSync(dest, 0o755);
    return dest;
  }
  const stage = join(tmpdir(), `oi-node-${platform}-${Date.now()}`);
  mkdirSync(stage, { recursive: true });
  let extracted;
  if (spec.kind === "win") {
    // Windows builds ship as .zip only.
    const asset = `${spec.nodeDir}.zip`;
    const url = `https://nodejs.org/dist/v${NODE_VERSION}/${asset}`;
    const zipPath = join(stage, asset);
    execFileSync("curl", ["-fsSL", "-o", zipPath, url], { stdio: "inherit" });
    execFileSync("python3", ["-c",
      "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); m=[n for n in z.namelist() if n.endswith('node.exe')][0]; z.extract(m, sys.argv[2])",
      zipPath, stage], { stdio: "inherit" });
    extracted = join(stage, spec.nodeDir, "node.exe");
  } else {
    const asset = `${spec.nodeDir}.tar.xz`;
    const url = `https://nodejs.org/dist/v${NODE_VERSION}/${asset}`;
    const tarPath = join(stage, asset);
    execFileSync("curl", ["-fsSL", "-o", tarPath, url], { stdio: "inherit" });
    execFileSync("tar", ["-xJf", tarPath, "-C", stage, `${spec.nodeDir}/bin/node`], { stdio: "inherit" });
    extracted = join(stage, spec.nodeDir, "bin", "node");
  }
  const dest = join(runtimeDir, spec.kind === "win" ? "node.exe" : "node");
  copyFileSync(extracted, dest);
  if (spec.kind === "linux") chmodSync(dest, 0o755);
  rmSync(stage, { recursive: true, force: true });
  return dest;
}

function sourceCommit() {
  try { return execFileSync("git", ["-C", REPO, "rev-parse", "HEAD"], { encoding: "utf-8" }).trim(); }
  catch { return "unknown"; }
}

// VERSION manifest inside the package: Alpha version + source commit +
// platform + runtime (REV-G-001-88 requirement 1).
function writeVersionManifest(pkgDir, platform) {
  const manifest = {
    product: "OI",
    channel: "alpha",
    version: ALPHA_VERSION,
    platform,
    sourceCommit: sourceCommit(),
    builtAt: new Date().toISOString(),
    nodeRuntime: "v" + NODE_VERSION,
    dataDir: "~/.o-harness (separate from the installation; configuration survives updates)",
  };
  writeFileSync(join(pkgDir, "VERSION"), JSON.stringify(manifest, null, 2) + "\n", "utf-8");
}

const OI_RECOVER_SH = `#!/bin/sh
# OI Alpha — crash-recovery launcher: EXPLICIT restore-lock recovery after an
# unclean shutdown (crash / power loss). Run ./oi.sh again afterwards.
ROOT="$(cd "$(dirname "$0")" && pwd)"
exec "$ROOT/runtime/node" --experimental-strip-types --no-warnings \\
  "$ROOT/app/packages/cli/src/bin.ts" instances recover
`;

const JUNCTION_NAMES = ["core", "protocol", "plugin-local", "gateway", "cli"];

const OI_SH = `#!/bin/sh
# OI Alpha — launcher (gateway). Owns the process lifecycle: starts the
# bundled Node runtime against the bundled gateway. Ctrl+C / SIGTERM perform
# a GOVERNED stop (resources released, config preserved). No system
# Node/pnpm/TypeScript, no JSON editing. Flags pass through, e.g.:
#   ./oi.sh --host 127.0.0.1 --port 8710
ROOT="$(cd "$(dirname "$0")" && pwd)"
exec "$ROOT/runtime/node" --experimental-strip-types --no-warnings \\
  "$ROOT/app/packages/cli/src/bin.ts" gateway start "$@"
`;

const OI_DOCTOR_SH = `#!/bin/sh
# OI Alpha — diagnostics launcher. Exports a secret-redacted report:
#   ./oi-doctor.sh --export diagnostics.json
ROOT="$(cd "$(dirname "$0")" && pwd)"
exec "$ROOT/runtime/node" --experimental-strip-types --no-warnings \\
  "$ROOT/app/packages/cli/src/bin.ts" doctor "$@"
`;

function writeQuickstart(pkgDir, platform) {
  const spec = PLATFORMS[platform];
  const run = spec.kind === "win" ? "oi.bat" : "./oi.sh";
  const doctor = spec.kind === "win" ? "oi-doctor.bat --export diagnostics.json" : "./oi-doctor.sh --export diagnostics.json";
  const recover = spec.kind === "win" ? "oi-recover.bat" : "./oi-recover.sh";
  const extract = spec.kind === "win"
    ? "Estrai lo zip in una cartella (tasto destro -> \"Tutto estrai\", oppure `tar -xf <file>`)."
    : "Estrai l'archivio: `tar -xzf <file>` (otterrai la cartella del pacchetto).";
  const text = `# OI Alpha — guida rapida per i tester (${platform})

Questo pacchetto e' AUTOCONTENUTO: non devi installare Node.js, pnpm o
TypeScript, e non devi modificare alcun file JSON.

## 1. Verifica l'integrità (consigliata)

Ogni archivio ha un checksum SHA-256 accanto (<file>.sha256):

- Linux: \`sha256sum -c oi-alpha1-${platform}.tar.gz.sha256\`
- Windows: \`certutil -hashfile oi-alpha1-${platform}.zip SHA256\` e confronta
  con il contenuto di <file>.zip.sha256.

Il file VERSION dentro il pacchetto riporta versione Alpha, commit di origine,
piattaforma e runtime bundlato.

## 2. Estrai ed avvia

${extract}

Entra nella cartella estratta e avvia il launcher:

\`\`\`sh
${run}
\`\`\`

Il gateway stampa l'indirizzo (ws://...), l'URL di health e il percorso del
config. Per fermarlo: Ctrl+C (arresto GOVERNATO: porta, dati e lock vengono
rilasciati ordinatamente; la configurazione e' preservata).

## 3. Apri l'interfaccia

Apri nel browser l'URL del gateway (di default \`http://127.0.0.1:<porta>/\`).
Inserisci il token mostrato all'avvio (oppure recuperalo con
\`runtime/node app/packages/cli/src/bin.ts token\`). La prima apertura avvia
la configurazione GUIDATA conversazionale: il modello (o la modalita'
deterministica) ti accompagna nell'inserimento del nome, del modello locale
e delle funzionalita'.

## 4. Collega un modello locale

Nella configurazione guidata indica l'endpoint del tuo modello locale
(es. Ollama: \`http://127.0.0.1:11434/v1\`; vLLM: \`http://127.0.0.1:8000/v1\`)
e il modello. Il backend verifica raggiungibilita', presenza del modello e
inferenza reale prima di considerarlo disponibile.

## 5. Uso, persistenza e aggiornamenti

Dopo la configurazione, «Apri la chat» porta all'applicazione ordinaria.
Chiudendo e riaprendo OI — o dopo un AGGIORNAMENTO del pacchetto — la
configurazione e' preservata: i dati vivono in \`~/.o-harness\`, SEPARATI
dalla cartella di installazione (sostituzione la cartella estratta non
tocca i tuoi dati).

Per modificare la configurazione in seguito, riapri la chat guidata dalle
impostazioni.

## 6. Diagnostica esportabile

\`\`\`sh
${doctor}
\`\`\`

Genera un report JSON con redazione ATTIVA dei segreti (token, apiKey,
header di autenticazione mai esportati).

## 7. Crash recovery (arresto non pulito)

Se OI non si è chiuso ordinariamente (crash o mancanza di energia), l'avvio
viene RIFIUTATO e il messaggio indica il comando esatto di recupero. In
pratica:

\`\`\`sh
${recover}
\`\`\`

poi riavvia con ${run}. I dati e la configurazione in \`~/.o-harness\` sono
preservati: il recupero bonifica il lock e ripristina eventuali restore
interrotti.

## note

- Runtime bundlato: Node v${NODE_VERSION} (>= 23.6 richiesto per il
  type-stripping TypeScript).
- Stato (config, token, sessioni) in \`~/.o-harness\`; il pacchetto resta
  riproducibile e la configurazione sopravvive agli aggiornamenti.
`;
  writeFileSync(join(pkgDir, "README-ALPHA.md"), text, "utf-8");
}

function archive(pkgDir, platform, outDir) {
  const spec = PLATFORMS[platform];
  mkdirSync(outDir, { recursive: true });
  const base = join(outDir, `oi-alpha1-${platform}`);
  rmSync(`${base}.${spec.archive}`, { force: true });
  rmSync(`${base}.${spec.archive}.sha256`, { force: true });
  const parent = dirname(pkgDir);
  const name = basename(pkgDir);
  if (spec.archive === "tar.gz") {
    execFileSync("tar", ["-czf", `${base}.tar.gz`, "-C", parent, name], { stdio: "inherit" });
    return `${base}.tar.gz`;
  }
  execFileSync("python3", ["-c",
    "import shutil,sys; shutil.make_archive(sys.argv[1], 'zip', sys.argv[2], sys.argv[3])",
    base, parent, name], { stdio: "inherit" });
  return `${base}.zip`;
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.platform) {
    console.log("Usage: node scripts/package-alpha.mjs --platform <linux-arm64|linux-x64|win-x64> [--out dist/]");
    if (!args.platform && !args.help) process.exit(1);
    return;
  }
  const spec = PLATFORMS[args.platform];
  if (!spec) throw new Error(`unknown platform '${args.platform}' (linux-arm64 | linux-x64 | win-x64)`);
  const pkgDir = join(args.outDir, `oi-alpha1-${args.platform}`);
  rmSync(pkgDir, { recursive: true, force: true });
  mkdirSync(pkgDir, { recursive: true });
  console.log(`[package-alpha] staging app for ${args.platform} ...`);
  stageApp(join(pkgDir, "app"), spec.kind);
  const native = process.platform === "linux" && process.arch === spec.arch && spec.kind === "linux";
  console.log(`[package-alpha] acquiring Node runtime (${native ? "host binary" : "nodejs.org download"}) ...`);
  nodeRuntime(join(pkgDir, "runtime"), args.platform);
  console.log("[package-alpha] writing launchers + VERSION + quickstart ...");
  writeVersionManifest(pkgDir, args.platform);
  if (spec.kind === "win") {
    // junction-creating launcher for the gateway ...
    const gwBat = [
      "@echo off",
      "setlocal enabledelayedexpansion",
      "rem OI Alpha launcher (Windows): creates workspace junctions at runtime,",
      "rem then starts the bundled gateway. Ctrl+C stops it (governed stop).",
      "set \"ROOT=%~dp0\"",
      "set \"NM=%ROOT%app\\node_modules\\@o-harness\"",
      "if not exist \"!NM!\" mkdir \"!NM!\"",
      "for %%P in (core protocol plugin-local gateway cli) do (",
      "  if not exist \"!NM!\\%%P\" mklink /J \"!NM!\\%%P\" \"%ROOT%app\\packages\\%%P\" >nul 2>&1",
      ")",
      "\"%ROOT%runtime\\node.exe\" --experimental-strip-types --no-warnings \"%ROOT%app\\packages\\cli\\src\\bin.ts\" gateway start %*",
    ];
    writeFileSync(join(pkgDir, "oi.bat"), gwBat.join("\r\n") + "\r\n", "utf-8");
    // ... and for diagnostics (same junction block, doctor command).
    const docBat = [
      "@echo off",
      "setlocal enabledelayedexpansion",
      "rem OI Alpha diagnostics launcher (Windows): exports a secret-redacted",
      "rem report, e.g.  oi-doctor.bat --export diagnostics.json",
      "set \"ROOT=%~dp0\"",
      "set \"NM=%ROOT%app\\node_modules\\@o-harness\"",
      "if not exist \"!NM!\" mkdir \"!NM!\"",
      "for %%P in (core protocol plugin-local gateway cli) do (",
      "  if not exist \"!NM!\\%%P\" mklink /J \"!NM!\\%%P\" \"%ROOT%app\\packages\\%%P\" >nul 2>&1",
      ")",
      "\"%ROOT%runtime\\node.exe\" --experimental-strip-types --no-warnings \"%ROOT%app\\packages\\cli\\src\\bin.ts\" doctor %*",
    ];
    writeFileSync(join(pkgDir, "oi-doctor.bat"), docBat.join("\r\n") + "\r\n", "utf-8");
    const recBat = [
      "@echo off",
      "setlocal enabledelayedexpansion",
      "rem OI Alpha crash-recovery launcher (Windows): explicit restore-lock",
      "rem recovery after an unclean shutdown (crash / power loss).",
      "set \"ROOT=%~dp0\"",
      "set \"NM=%ROOT%app\\node_modules\\@o-harness\"",
      "if not exist \"!NM!\" mkdir \"!NM!\"",
      "for %%P in (core protocol plugin-local gateway cli) do (",
      "  if not exist \"!NM!\\%%P\" mklink /J \"!NM!\\%%P\" \"%ROOT%app\\packages\\%%P\" >nul 2>&1",
      ")",
      "\"%ROOT%runtime\\node.exe\" --experimental-strip-types --no-warnings \"%ROOT%app\\packages\\cli\\src\\bin.ts\" instances recover %*",
    ];
    writeFileSync(join(pkgDir, "oi-recover.bat"), recBat.join("\r\n") + "\r\n", "utf-8");
  } else {
    writeFileSync(join(pkgDir, "oi.sh"), OI_SH, "utf-8");
    chmodSync(join(pkgDir, "oi.sh"), 0o755);
    writeFileSync(join(pkgDir, "oi-doctor.sh"), OI_DOCTOR_SH, "utf-8");
    chmodSync(join(pkgDir, "oi-doctor.sh"), 0o755);
    writeFileSync(join(pkgDir, "oi-recover.sh"), OI_RECOVER_SH, "utf-8");
    chmodSync(join(pkgDir, "oi-recover.sh"), 0o755);
  }
  writeQuickstart(pkgDir, args.platform);
  console.log("[package-alpha] archiving ...");
  const out = archive(pkgDir, args.platform, args.outDir);
  const hash = sha256File(out);
  writeFileSync(`${out}.sha256`, `${hash}  ${basename(out)}\n`, "utf-8");
  console.log(`[package-alpha] SHA-256: ${hash}`);
  console.log(`[package-alpha] DONE -> ${out} (+ ${basename(out)}.sha256)`);
}

main().catch((err) => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
