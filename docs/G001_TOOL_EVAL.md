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
