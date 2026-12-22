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
