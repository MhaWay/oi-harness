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

// PKG-BC01: verify a downloaded runtime archive against the OFFICIAL
// versioned reference — nodejs.org publishes SHASUMS256.txt per release.
// The digest check happens BEFORE extraction and is FAIL-CLOSED: a missing
// reference entry or any mismatch aborts the build (no extraction, ever).
function verifyOfficialShasums(assetName, url, stage) {
  const sumsUrl = `https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`;
  const sumsPath = join(stage, "SHASUMS256.txt");
  execFileSync("curl", ["-fsSL", "-o", sumsPath, sumsUrl], { stdio: "inherit" });
  const sums = readFileSync(sumsPath, "utf8");
  const line = sums.split("\n").map((l) => l.trim()).find((l) => l.split(/\s+/)[1] === assetName);
  if (!line) {
    throw new Error(`PKG-BC01: official SHASUMS256.txt (v${NODE_VERSION}) has no entry for ${assetName} — refusing to extract`);
  }
  const expected = line.split(/\s+/)[0].toLowerCase();
  const actual = sha256File(join(stage, assetName));
  if (actual !== expected) {
    throw new Error(
      `PKG-BC01: SHA-256 MISMATCH for ${assetName}: official v${NODE_VERSION} SHASUMS256.txt expects ${expected}, archive has ${actual} — refusing to extract`,
    );
  }
  console.log(`[package-alpha] PKG-BC01: ${assetName} SHA-256 VERIFIED against official nodejs.org v${NODE_VERSION} SHASUMS256.txt`);
  return { source: "nodejs.org", url, shasumsReference: sumsUrl, sha256: actual, verifiedBeforeExtraction: true };
}

// Acquire the Node runtime binary into runtimeDir. Native platform => copy
// the host binary (provenance recorded); cross platform => download the
// official nodejs.org build with PKG-BC01 digest verification. Returns
// { path, provenance } — the provenance block lands in the VERSION manifest.
function nodeRuntime(runtimeDir, platform) {
  const spec = PLATFORMS[platform];
  mkdirSync(runtimeDir, { recursive: true });
  const native = process.platform === "linux" && process.arch === spec.arch && spec.kind === "linux";
  if (native) {
    const dest = join(runtimeDir, "node");
    copyFileSync(process.execPath, dest);
    chmodSync(dest, 0o755);
    return {
      path: dest,
      provenance: {
        source: "host-copy",
        note: "binario copiato dall'host di build (lo STESSO interprete che esegue la build); digest SHA-256 registrato per provenienza verificabile",
        hostNodeVersion: process.version,
        hostPlatform: process.platform,
        hostArch: process.arch,
        sha256: sha256File(dest),
        copiedAt: new Date().toISOString(),
      },
    };
  }
  const stage = join(tmpdir(), `oi-node-${platform}-${Date.now()}`);
  mkdirSync(stage, { recursive: true });
  let extracted;
  let provenance;
  if (spec.kind === "win") {
    // Windows builds ship as .zip only.
    const asset = `${spec.nodeDir}.zip`;
    const url = `https://nodejs.org/dist/v${NODE_VERSION}/${asset}`;
    const zipPath = join(stage, asset);
    execFileSync("curl", ["-fsSL", "-o", zipPath, url], { stdio: "inherit" });
    provenance = verifyOfficialShasums(asset, url, stage); // PKG-BC01: BEFORE extraction
    execFileSync("python3", ["-c",
      "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); m=[n for n in z.namelist() if n.endswith('node.exe')][0]; z.extract(m, sys.argv[2])",
      zipPath, stage], { stdio: "inherit" });
    extracted = join(stage, spec.nodeDir, "node.exe");
  } else {
    const asset = `${spec.nodeDir}.tar.xz`;
    const url = `https://nodejs.org/dist/v${NODE_VERSION}/${asset}`;
    const tarPath = join(stage, asset);
    execFileSync("curl", ["-fsSL", "-o", tarPath, url], { stdio: "inherit" });
    provenance = verifyOfficialShasums(asset, url, stage); // PKG-BC01: BEFORE extraction
    execFileSync("tar", ["-xJf", tarPath, "-C", stage, `${spec.nodeDir}/bin/node`], { stdio: "inherit" });
    extracted = join(stage, spec.nodeDir, "bin", "node");
  }
  const dest = join(runtimeDir, spec.kind === "win" ? "node.exe" : "node");
  copyFileSync(extracted, dest);
  if (spec.kind === "linux") chmodSync(dest, 0o755);
  rmSync(stage, { recursive: true, force: true });
  return { path: dest, provenance };
}

function sourceCommit() {
  try { return execFileSync("git", ["-C", REPO, "rev-parse", "HEAD"], { encoding: "utf-8" }).trim(); }
  catch { return "unknown"; }
}

// VERSION manifest inside the package: Alpha version + source commit +
// platform + runtime (REV-G-001-88 requirement 1).
function writeVersionManifest(pkgDir, platform, runtimeInfo) {
  const manifest = {
    product: "OI",
    channel: "alpha",
    version: ALPHA_VERSION,
    platform,
    sourceCommit: sourceCommit(),
    builtAt: new Date().toISOString(),
    nodeRuntime: "v" + NODE_VERSION,
    // PKG-BC01: runtime provenance — host-copy (native) or nodejs.org
    // download with SHA-256 verified against the official versioned
    // SHASUMS256.txt BEFORE extraction (fail-closed).
    runtimeProvenance: runtimeInfo?.provenance ?? { source: "unknown" },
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

// PKG-BC02: hardened Windows junction bootstrap, shared by all three .bat
// launchers. NO delayed expansion (paths with spaces, accents or "!"
// survive). Stale junctions (folder moved) are REPAIRED: rmdir removes the
// LINK only — never the target — and mklink recreates it against the
// CURRENT %ROOT%. Every failure prints a comprehensible ASCII-Italian
// error and exits with code 1. Junctions need NO administrator rights.
const WIN_JUNCTION_BLOCK = [
  "@echo off",
  "setlocal",
  "rem OI Alpha launcher (Windows) — junction bootstrap (PKG-BC02 hardened).",
  "set \"ROOT=%~dp0\"",
  "set \"NM=%ROOT%app\\node_modules\\@o-harness\"",
  "mkdir \"%NM%\" 2>nul",
  "if not exist \"%NM%\" (",
  "  echo OI ERROR: impossibile creare la cartella: %NM%",
  "  echo Verifica i permessi di scrittura sulla cartella di estrazione.",
  "  exit /b 1",
  ")",
  "for %%P in (core protocol plugin-local gateway cli) do (",
  "  if not exist \"%ROOT%app\\packages\\%%P\\package.json\" (",
  "    echo OI ERROR: file dell\'applicazione mancanti: %ROOT%app\\packages\\%%P",
  "    echo Il pacchetto sembra corrotto o incompleto: ri-estrarre l\'archivio.",
  "    exit /b 1",
  "  )",
  "  rmdir \"%NM%\\%%P\" 2>nul",
  "  mklink /J \"%NM%\\%%P\" \"%ROOT%app\\packages\\%%P\" >nul",
  "  if errorlevel 1 (",
  "    echo OI ERROR: impossibile creare il junction per: %%P",
  "    echo Percorso: %NM%\\%%P",
  "    echo Chiudi le eventuali istanze di OI in corso, poi riprova.",
  "    exit /b 1",
  "  )",
  "  if not exist \"%NM%\\%%P\\package.json\" (",
  "    echo OI ERROR: junction non verificato per: %%P",
  "    echo Il junction non risolve ai file dell\'applicazione.",
  "    exit /b 1",
  "  )",
  ")",
];

// PKG-BC03: Windows browser auto-opener — waits for the gateway health
// endpoint, then opens the default browser. Exits quietly on a 60s timeout
// (the manual path stays available). Written into app/opener.mjs.
const OPENER_MJS = `// OI Alpha — Windows browser auto-opener (PKG-BC03). Waits for the gateway
// health endpoint, then opens the default browser. Exits quietly on timeout.
const a = process.argv.slice(2);
let port = "8710";
for (let i = 0; i < a.length; i++) {
  if (a[i].startsWith("--port=")) port = a[i].slice(7);
  else if (a[i] === "--port" && a[i + 1]) port = a[i + 1];
}
port = String(port).replace(/[^0-9]/g, "") || "8710";
const url = "http://127.0.0.1:" + port + "/";
const deadline = Date.now() + 60000;
const timer = setInterval(async () => {
  try {
    const r = await fetch("http://127.0.0.1:" + port + "/health");
    if (r.ok) {
      clearInterval(timer);
      const { exec } = await import("node:child_process");
      exec('cmd /c start "" "' + url + '"', () => setTimeout(() => process.exit(0), 1500));
      return;
    }
  } catch { /* not up yet */ }
  if (Date.now() > deadline) {
    clearInterval(timer);
    console.error("opener: gateway not healthy in 60s — open " + url + " manually");
    process.exit(0);
  }
}, 1000);
`;

const OI_SH = `#!/bin/sh
# OI Alpha — launcher (gateway). Owns the process lifecycle: starts the
# bundled Node runtime, opens the browser once healthy (PKG-BC03), and
# Ctrl+C / SIGTERM perform a GOVERNED stop (resources released, config
# preserved). No system Node/pnpm/TypeScript, no JSON editing. Flags pass
# through, e.g.:  ./oi.sh --host 127.0.0.1 --port 8710
ROOT="$(cd "$(dirname "$0")" && pwd)"
NODE="$ROOT/runtime/node"
BIN="$ROOT/app/packages/cli/src/bin.ts"
# parse --port for the browser URL (default 8710 = gateway default port)
PORT=8710
parse_port() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --port=*) PORT="\${1#--port=}" ;;
      --port) [ "$#" -ge 2 ] && PORT="$2" ;;
    esac
    shift
  done
}
parse_port "$@"
"$NODE" --experimental-strip-types --no-warnings "$BIN" gateway start "$@" &
NP=$!
# Signal discipline: Ctrl+C reaches the gateway DIRECTLY (same process
# group) and its own handler performs the governed stop — the launcher must
# NOT double-send (a second signal would force-exit). A TERM targeted at
# the launcher is forwarded ONCE.
trap '' INT
trap 'kill -TERM $NP 2>/dev/null' TERM
# wait for health (up to ~15s), then auto-open the browser (PKG-BC03)
"$NODE" -e "const p=process.argv[1];(async()=>{for(let i=0;i<30;i++){try{const r=await fetch('http://127.0.0.1:'+p+'/health');if(r.ok)process.exit(0)}catch(e){}await new Promise(r=>setTimeout(r,500))}process.exit(1)})()" "$PORT" >/dev/null 2>&1
if [ $? -eq 0 ] && kill -0 $NP 2>/dev/null; then
  URL="http://127.0.0.1:$PORT/"
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 &
  elif command -v sensible-browser >/dev/null 2>&1; then
    sensible-browser "$URL" >/dev/null 2>&1 &
  else
    echo "open in your browser: $URL"
  fi
fi
wait $NP
exit $?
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
piattaforma, runtime bundlato e la PROVENIENZA del runtime: copia dall'host
(con digest SHA-256 registrato) oppure download nodejs.org con SHA-256
VERIFICATO rispetto al riferimento ufficiale SHASUMS256.txt della versione
PRIMA dell'estrazione (fail-closed: qualsiasi scostamento blocca la build).

## 2. Estrai ed avvia

${extract}

Entra nella cartella estratta e avvia il launcher:

\`\`\`sh
${run}
\`\`\`

Il gateway stampa l'indirizzo (ws://...), l'URL di health, il percorso del
config e un **codice di avvio locale** (one-time, valido 10 minuti). Per
fermarlo: Ctrl+C (arresto GOVERNATO: porta, dati e lock vengono
rilasciati ordinatamente; la configurazione e' preservata).

## 3. Apri l'interfaccia (bootstrap locale)

Quando il gateway è sano il launcher **apre automaticamente il browser**.
Nella pagina di connessione inserisci il **codice di avvio** mostrato nel
terminale («or with the start code shown in the terminal» — one-time, valido
10 minuti). La sessione viaggia con un cookie locale: **nessun token
amministrativo permanente in URL, cronologia o log**.

Percorso manuale (fallback, invariato): apri \`http://127.0.0.1:<porta>/\`
e incolla il token (recuperalo con
\`runtime/node app/packages/cli/src/bin.ts token\`).

La prima apertura avvia la configurazione GUIDATA conversazionale: il
modello (o la modalita' deterministica) ti accompagna nell'inserimento del
nome, del modello locale e delle funzionalita'.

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
  const runtimeInfo = nodeRuntime(join(pkgDir, "runtime"), args.platform);
  console.log("[package-alpha] writing launchers + VERSION + quickstart ...");
  writeVersionManifest(pkgDir, args.platform, runtimeInfo);
  if (spec.kind === "win") {
    // PKG-BC02: all three launchers share the hardened junction block
    // (verify + repair stale junctions + comprehensible errors, no admin).
    // PKG-BC03: the gateway launcher also starts the quiet browser opener.
    const writeBat = (name, tail) => {
      writeFileSync(join(pkgDir, name), WIN_JUNCTION_BLOCK.concat(tail).join("\r\n") + "\r\n", "utf-8");
    };
    writeBat("oi.bat", [
      "rem PKG-BC03: auto-open the browser once the gateway is healthy (quiet).",
      "start \"\" /min \"%ROOT%runtime\\node.exe\" \"%ROOT%app\\opener.mjs\" %*",
      "\"%ROOT%runtime\\node.exe\" --experimental-strip-types --no-warnings \"%ROOT%app\\packages\\cli\\src\\bin.ts\" gateway start %*",
    ]);
    writeBat("oi-doctor.bat", [
      "\"%ROOT%runtime\\node.exe\" --experimental-strip-types --no-warnings \"%ROOT%app\\packages\\cli\\src\\bin.ts\" doctor %*",
    ]);
    writeBat("oi-recover.bat", [
      "\"%ROOT%runtime\\node.exe\" --experimental-strip-types --no-warnings \"%ROOT%app\\packages\\cli\\src\\bin.ts\" instances recover %*",
    ]);
    writeFileSync(join(pkgDir, "app", "opener.mjs"), OPENER_MJS, "utf-8");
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
