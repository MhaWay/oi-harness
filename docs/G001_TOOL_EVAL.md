# G-R08-PROVIDER — Offline Tool-Eval Bench 3.2

## Comando unico
```bash
pnpm tool-eval -- --profile qwen4 --mode all --output /tmp/tool-eval-qwen4.json
pnpm tool-eval -- --profile nemoChonkNano --mode all --output /tmp/tool-eval-nemo.json
```
`--mode` accetta `raw`, `legacy`, `oi` o `all`; `--model` sovrascrive l'identificativo del modello a runtime.

## Adapter e formato
- `tool-eval-runner.ts` espone RAW, LEGACY e OI con gli stessi task, strumenti e condizioni iniziali.
- `generation-proxy.ts` applica la normalizzazione prima dell'inference e registra separatamente payload native e normalizzati.
- Il JSONinclude `success`, `toolCorrect`, `recovery`, `recoveryRate`, `actualTokenConsumption`, `ttftMs`, `latencyMs`, `inferenceCount`, `duplicateEffects`, `authorityViolations` e `harnessOverhead`.
- Gli ID modello sono configurabili a runtime; i doubles HTTP/tokenizer/device sono dichiarati e non rappresenta validazione di un modello reale.

## Compatibilità e prerequisiti
- Integrazione offline con formato Tool-Eval Bench 3.2 verificata con entrambi i profili.
- Per la validazione reale servono endpoint modello e credential autorizzati, il servizio Tool-Eval Bench 3.2 e le autorizzazioni separate per Spark, dispositivi e canali.
- Stato: integration offline completata; validazione con modelli reali `NOT_PERFORMED`.

## Evidenze CI e comando verificato

- `pnpm tool-eval -- --profile qwen4 --mode all` e `pnpm tool-eval -- --profile nemoChonkNano --mode all`: exit 0 per entrambi.
- CI seriale: `/tmp/g001-b7-serial/run-ADjgjw/report.json` — 164/164 Passed.
- CI concorrente: unit `/tmp/g001-ci-unit/run-2Q2rlT/report.json`, integration `/tmp/g001-ci-integration/run-4BX619/report.json`, fault `/tmp/g001-ci-fault/run-IkXetM/report.json`, benchmark `/tmp/g001-ci-benchmark/run-5JCzd0/report.json`, E2E `/tmp/g001-ci-e2e/run-lPAGSe/report.json` — 164/164 Passed.

## Integrazione effettiva con Tool-Eval Bench 3.2

- `pnpm tool-eval:probe`: CLI reale `/home/mhaway/benchmarks/tool-eval-3.2/.venv/bin/tool-eval-bench probe --check-tools` con provider OpenAI-compatible controllato; esito `status: ok`, `parsed: true`, `arguments_intact: true`.
- `pnpm tool-eval:dry-run`: `run --dry-run` con scenario pack reale; esito `total_scenarios: 69`, `estimated_minutes: 20.7`, senza inference reali.
- I due comandi usano solo un provider controllato `probe_ping`; nessun servizio Spark o modello reale è stato chiamato.

Prerequisiti per l'esecuzione dei benchmark reali: endpoint OpenAI-compatible e credential autorizzati, scenario pack/tool catalog reali, autorizzazioni separate per Spark, dispositivi e canali. La validazione con modelli reali resta `NOT_PERFORMED`.

## G-R08-P01/P02 — campagna reale preparata

- P01: il runner offline supporta l'esecuzione di una singola modalità senza eseguirne implicitamente le altre; ogni scenario usa una directory temporanea indipendente, senza contaminazione di memoria o sessioni.
- P02: `pnpm tool-eval:campaign` genera la matrice `Qwen4 35B` e `NemoChonk Nano` per RAW/LEGACY/OI, con endpoint e Spark authorization `pending`.
- Il dry-run reale di Tool-Eval Bench 3.2 conserva i 69 scenario originali e il sistema di scoring; i risultati originali non sono sovrascritti. Le metriche supplementari di OI sono registrate separatamente.
- Execution reale sui servizi Spark: `PENDING` e richiede authorize esplicita di Manu.

## Evidenze finali della campagna

- CI seriale: `/tmp/g001-final-campaign-serial/run-QsxWmv/report.json` — 164/164 Passed.
- CI concorrente: unit `/tmp/g001-ci-unit/run-iBP42o/report.json`, integration `/tmp/g001-ci-integration/run-WDUPjM/report.json`, fault `/tmp/g001-ci-fault/run-TrGVhk/report.json`, benchmark `/tmp/g001-ci-benchmark/run-FjCpuC/report.json`, E2E `/tmp/g001-ci-e2e/run-ZDvhxH/report.json` — 164/164 Passed.
- Matrice reale preparata: Qwen4 35B e NemoChonk Nano, RAW/LEGACY/OI `pending`; Spark authorization `pending`.
