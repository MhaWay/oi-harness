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
