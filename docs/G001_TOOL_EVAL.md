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

## G-R08-P03 — execution bridge: scenario originale through RAW, LEGACY, OI

- `pnpm tool-eval:bridge` esegue lo scenario ORIGINALE TC-01 (Direct Specialist Match) attraverso le tre modalità usando la CLI, l'orchestrator, l'esecuzione dei tool e lo scoring originali di Tool-Eval Bench 3.2 — nessuno di questi elementi è stato modificato.
- RAW: la CLI parla direttamente con il provider controllato (nessun harness). LEGACY: relay non governato (baseline di confronto dichiarata, non superficie di produzione). OI: relay governato — ogni turno attraversa il percorso di ammissione reale (verifica authority GrantsStore con rifiuto fail-closed, registrazione governedAt/provenance, accounting deterministico dei token, entry di audit su SessionsStore reale, trace sanitizzata).
- I tool del benchmark NON vengono mai eseguiti dall'harness: le tool call sono relayate verbatim ed eseguite una sola volta dall'handler dello scenario originale. I generation limit sono inoltrati invariati in ogni modalità.
- Esecuzione witness (`packages/gateway/test/g001-p03-bridge.test.ts`, 3 test): TC-01 completa in tutte e tre le modalità con verdict originale identico (`pass`, 2/2 punti, "Used get_weather with Berlin only."); una sola esecuzione del tool per modalità; trace OI interamente `admitted` con stime di token; trace sanitizzate (nessun contenuto dei messaggi); generation limit identici fra legacy e OI; ammissione OI fail-closed senza grant esplicito (403 `admission_denied`).
- Isolamento: ogni modalità usa una directory dati temporanea indipendente (store reali); la persistenza sqlite del benchmark è isolata per modalità tramite la directory di lavoro.
- DOUBLES DICHIARATI: il modello a monte è un doppio di trasporto scriptato; le stime token sono deterministiche (adapter `calibrated`), non conteggi esatti del provider. Nessuna evidenza di successo è fabbricata.
- La campagna reale completa (414 esecuzioni) resta soggetta all'autorizzazione esplicita dei servizi Spark; questo bridge valida il percorso di esecuzione con provider controllato.
