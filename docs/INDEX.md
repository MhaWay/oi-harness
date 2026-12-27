# Indice della documentazione OI

Indice completo dei documenti del repo `o-harness` (OI). Raggruppati per
area; ogni voce indica lo scopo e lo stato. I registri operativi privati
(coordinamento, matrici capacità, staging di consegna) vivono FUORI dal repo
(e `.oi-sync-private/`) e non sono committati.

## 1. Prodotto e Alpha 1

| Documento | Scopo | Stato |
|---|---|---|
| [../README.md](../README.md) | README principale: installazione, primo avvio, uso quotidiano, governance, stato verifica, limiti | corrente (0.1.0-alpha.1) |
| [ALPHA-WIZARD-QUICKSTART.md](ALPHA-WIZARD-QUICKSTART.md) | Guida rapida tester al Wizard Chat conversazionale | corrente |
| [CLI-QUICKSTART.md](CLI-QUICKSTART.md) | Quickstart CLI storico (sviluppo): gateway, devices, sessions, minions, memory, chat, pair, auth | storico/dev |

## 2. Contratti e congelamenti (governance)

| Documento | Scopo | Stato |
|---|---|---|
| [G001_CONTRACT_V02.md](G001_CONTRACT_V02.md) | Contratti congelati A–F: IAM, kernel esecuzione, cognitive runtime, broker, PairingStore; divieti espliciti | FROZEN |
| [CONTRACT-FREEZE-C001.md](CONTRACT-FREEZE-C001.md) | Congelamento contratto C001 | FROZEN |
| [CONTRACT-FREEZE-D001.md](CONTRACT-FREEZE-D001.md) | Congelamento contratto D001 | FROZEN |
| [CONTRACT-FREEZE-E001.md](CONTRACT-FREEZE-E001.md) | Congelamento contratto E001 (rifiuto private-only WhatsApp) | FROZEN |
| [CONTRACT-FREEZE-F001.md](CONTRACT-FREEZE-F001.md) | Congelamento contratto F001 | FROZEN |
| [SPEC-B003.md](SPEC-B003.md) | Specifica B003 (contratti verified-effect/resume/identity) | corrente |
| [SPEC-C001.md](SPEC-C001.md) | Specifica C001 | corrente |
| [SPEC-D001.md](SPEC-D001.md) | Specifica D001 | corrente |
| [SPEC-E001.md](SPEC-E001.md) | Specifica E001 | corrente |
| [SPEC-F001.md](SPEC-F001.md) | Specifica F001 | corrente |
| [REUSE-AUDIT-D001.md](REUSE-AUDIT-D001.md) | Audit riuso D001 | corrente |
| [REUSE-AUDIT-E001.md](REUSE-AUDIT-E001.md) | Audit riuso E001 | corrente |
| [REUSE-AUDIT-F001.md](REUSE-AUDIT-F001.md) | Audit riuso F001 | corrente |

## 3. Piani, baseline e readiness

| Documento | Scopo | Stato |
|---|---|---|
| [G001_EXECUTION_PLAN.md](G001_EXECUTION_PLAN.md) | Piano di esecuzione G001 (tranche WC) | corrente |
| [G001_BASELINE_MANIFEST.md](G001_BASELINE_MANIFEST.md) | Manifest baseline del repo | corrente |
| [G001_READINESS.md](G001_READINESS.md) | Checklist readiness | corrente |
| [G001_RUNNER.md](G001_RUNNER.md) | Runner di test e manifest suite | corrente |
| [G001_OPS_RUNBOOK.md](G001_OPS_RUNBOOK.md) | Runbook operativo (avvio/arresto/recupero/diagnostica) | corrente |
| [G001_DRILL_ARM64.md](G001_DRILL_ARM64.md) | Drill su ARM64 (DGX Spark) | corrente |

## 4. Benchmark, audit e analisi storiche

| Documento | Scopo | Stato |
|---|---|---|
| [G001_BENCHMARK.md](G001_BENCHMARK.md) | Benchmark comparativo | storico |
| [G001_TOOL_EVAL.md](G001_TOOL_EVAL.md) | Valutazione tool (dev-tool, escluso dal conteggio prodotto) | storico/dev |
| [G001_P11_CONTEXT_COST_AUDIT.md](G001_P11_CONTEXT_COST_AUDIT.md) | Audit costo contesto P11 | storico |
| [G001_P12_EXPERIMENTAL_DESIGN.md](G001_P12_EXPERIMENTAL_DESIGN.md) | Design sperimentale P12 | storico |
| [G001_P12_PRE_EXECUTION_PACKAGE.md](G001_P12_PRE_EXECUTION_PACKAGE.md) | Pacchetto pre-esecuzione P12 | storico |
| [G001_P13_ADAPTIVE_CONTEXT_SELECTION.md](G001_P13_ADAPTIVE_CONTEXT_SELECTION.md) | Selezione contesto adattiva P13 | storico |
| [G001_P14_INTEGRATED_PACKAGE.md](G001_P14_INTEGRATED_PACKAGE.md) | Pacchetto integrato P14 | storico |
| [G001_P14_PERSISTENT_ASSISTANT_BENCHMARK.md](G001_P14_PERSISTENT_ASSISTANT_BENCHMARK.md) | Benchmark assistente persistente P14 | storico |
| [G001_P14_SCORING_FIDELITY_AUDIT.md](G001_P14_SCORING_FIDELITY_AUDIT.md) | Audit fedeltà scoring P14 | storico |
| [G001_P14_TRACK_A_CAMPAIGN.md](G001_P14_TRACK_A_CAMPAIGN.md) | Campagna Track A P14 | storico |
| [G001_PILOT_FORENSICS.md](G001_PILOT_FORENSICS.md) | Forensiche pilota | storico |

## 5. Design di sistema

| Documento | Scopo | Stato |
|---|---|---|
| [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) | Design di sistema: gateway, chat runtime, device, canali, persistenza | corrente |

## 6. Convenzioni di verifica (riferimento rapido)

- **Scala L0–L4**: L0 assente/progettata; L1 implementata con verifica
  insufficiente; L2 verificata isolatamente; L3 integrata e verificata nel
  percorso applicativo; L4 verificata attraverso il prodotto installato.
- **Suite offline**: `node scripts/test-runner.mjs --category all`
  (275/275 verdi al commit corrente; manifest
  `scripts/g001-test-manifest.json` con 276 suite classificate; live-smoke
  esclusa senza `--include-live`).
- **Piattaforme**: linux-arm64 verificato attraverso il prodotto installato
  (DGX Spark, modello locale reale qwen4-35b via vLLM); linux-x64 e win-x64
  verificati solo strutturalmente (integrità archivio + checksum + VERSION +
  launcher) finché non avviati su host reale.
- **Matrici capacità**: inventario storico (112 componenti), matrice
  normalizzata (103 capacità prodotto) e riconciliazione richiesta dalla
  revisione vivono nel registro privato (fuori dal repo); il README pubblico
  riporta solo lo stato sintetico e onesto.
