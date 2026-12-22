# G-001 BENCHMARK — G-R07-F2

## Misurazione osservata
Il rig RAW/LEGACY/OI registra estimatedInputTokens, providerUsageTokens, payloadBytes, prompt/inference/runtime overhead, autorità sugli argomenti espliciti e recovery. Esempio osservato:

- RAW: estimatedInputTokens 6068, providerUsageTokens total 245, payloadBytes 24268.
- LEGACY: estimatedInputTokens 6139, providerUsageTokens total 245, payloadBytes 24554.
- OI: estimatedInputTokens 6347, providerUsageTokens total 245, payloadBytes 25391.
- Tutte le metriche authorityViolations del task valido sono 0; recovery del task valido è `NOT_MEASURED`.

## Limiti espliciti
- `generationComparable: false`: OI aggiunge `max_tokens:2048`, RAW/LEGACY non hanno lo stesso campo; `performance: NOT_MEASURED` per il confronto prestazionale.
- `restartOpenMission: NOT_MEASURED`: il cambio modello dopo restart senza missione aperta è testato, ma il restart con missione aperta resta da validare.
- Recovery controllato: retry operator esplicito `OBSERVED`, recoveryCount 1.
- Tool-Eval Bench: adapter deterministici `qwen4` e `nemoChonkNano`; nessun servizio Spark reale.

## Test
`g001-performance-benchmark.test.ts`: 5/5 Passed. Le regressioni provider restano in `g001-provider-benchmark.test.ts`: 6/6 Passed.


## G-R07-F3 — model switch e interoperabilità

- MS-01: witness `g001-model-switch.test.ts` 1/1 Passed. Una missione con checkpoint durable viene interrotta con SIGKILL, recuperata e continuata con il modello B tramite `b003Resume`; identity, deadline e epoch sono verificati e non ci sono effetti duplicati.
- MS-02: il benchmark registra `generationNative` e `generationNormalized`. La comparazione normalizzata è esplicita; le richieste native restano diverse e il performance native è `NOT_MEASURED`.
- MS-03: fixture `tool-eval-bench-3.2` per `qwen4` e `nemoChonkNano`, con adapter deterministici. Nessun servizio Spark reale.
- `g001-performance-benchmark.test.ts`: 5/5 Passed; targeting congiunto B3/C3/E3/F3: 34/34 Passed.


## G-R07-F4/E4 — normalized execution and recovery evidence

- `g001-generation-execution.test.ts`: 1/1 Passed. Il proxy applica `max_tokens`, `reasoning_effort` e `temperature` prima del forwarding; il backend registra le richieste normalizzate effettivamente ricevute, mentre i payload native restano separati.
- MS-01 include anche grant ridotto tra checkpoint e resume: il resume è rifiutato; il budget residuo non viene rimborsato e i step consumati non diminuiscono.
- MS-02 distingue `NATIVE`, `NORMALIZED_EXECUTION` e `NOT_MEASURED`; le metriche da risposte sintetiche restano etichettate come tali.

## Evidenze CI del quarto ciclo

- Targeting congiunto B4/E4/F4: 40/40 Passed.
- CI seriale e concorrente: 164/164 Passed in entrambe; categoria benchmark: 2/2.


## G-R07-E5/F5 — recovery decisions e validazione isolata

- CR-02/CR-03 includono anche refusal strutturata di resume non autorizzato su copia del journal reale, oltre a `MISSION_OPENED` con `running:false`.
- F4 resta `F4_ACCEPTED_FROZEN`: nessuna ulteriore espansione del benchmark sintetico. La próxima validazione significativa è Tool-Eval Bench con modelli reali.
- G-R08-OPS: drill Docker ARM64 isolato con release autosufficiente, health check reale, health failure indotta e `DEPLOY-ROLLED-BACK` verificato. Docker/ARM64/provider reali non equivalgono a production cutover.

## Evidenze B5 e G-R08-OPS

- CI seriale e concorrente: 164/164 Passed in entrambe.
- Drill Docker ARM64 isolato: prima release `DEPLOY-OK`, health failure indotta, `DEPLOY-ROLLED-BACK`, health check finale `{"ok":true}`.
- D-W08-R: retry quiescente del Gateway integrata; witness 6/6 Passed.

## G-R07-B6/E6 — shutdown ownership e recovery policy

- B6: presence ok:false/exception e late bind failure non rilasciano il mutex; retry quiescente lo rilascia solo dopo completare il drain.
- E5: refusal `RC-2 reconciliation required` documenta che la continuation senza riconciliazione è vietata; CR-01 include le prove pre-lancio.

## Evidenze B6

- CI seriale: `/tmp/g001-b6-serial/run-obrGac/report.json` — 164/164 Passed.
- CI concorrente: unit `/tmp/g001-ci-unit/run-4mD9hB/report.json`, integration `/tmp/g001-ci-integration/run-qPlLsn/report.json`, fault `/tmp/g001-ci-fault/run-Gc0ks4/report.json`, benchmark `/tmp/g001-ci-benchmark/run-Q7rbtQ/report.json`, E2E `/tmp/g001-ci-e2e/run-fObwsb/report.json` — 164/164 Passed.

## G-R07-B7/E7 — durability e Offline Tool-Eval

- B7.1: close failure del journal disabilita il writer; B7.2: late bind failure esegue teardown dei componenti inizializzati.
- E7: RC-2 è la refusal specifica per effetto irrisolto; resumeEpoch, dispatch ed effetti restano invariati dopo il refusal.
- Offline Tool-Eval Bench 3.2: comando `pnpm tool-eval -- --profile <qwen4|nemoChonkNano> --mode all`, adapter RAW/LEGACY/OI e metriche complete, inclusa TTFT. I servizi Spark reali restano prerequisito separato.

## Evidenze B7

- CI seriale e concorrente: 164/164 Passed in entrambe.
- Offline Tool-Eval Bench 3.2: comando unico verificato per qwen4 e nemoChonkNano; TTFT e metriche complete disponibili nel JSON.

## Evidenze finali della campagna

- CI seriale e concorrente: 164/164 Passed in entrambe.
- E8: assertion RC-2 exclusive, con invariance di resumeEpoch e assenza di nuovi dispatch.
- Tool-Eval 3.2: probe reale `arguments_intact: true` e dry-run di 69 scenario; matrice reale preparata senza execution Spark.
