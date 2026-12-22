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

## G-R08-P04 — Full harness comparison (Profile B)

Profilo A (relay comparison) resta invariato: RAW/LEGACY/OI con scoring originale
(`pnpm tool-eval:bridge`).

Profilo B (`pnpm tool-eval:bridge --profile full`): il benchmark conserva l'autorità
esclusiva sull'esecuzione simulata degli strumenti e sullo scoring; il catalogo dei
tool dello scenario è esposto al runtime OI attraverso l'adapter isolato del relay.
Punto di integrazione: il decision path del relay (`scripts/oi-model-server.mjs`,
profilo `full`), che esercita capacità OI reali e GENERALIZZABILI sul percorso
decisionale (nessuna conoscenza specifica dello scenario o del tool):

- **Validazione production**: `validateCatalogToolArguments` (export additivo di
  `packages/gateway/src/core/execution-adapter.ts`) valida ogni tool-call del modello
  contro lo schema originale del catalogo con lo STESSO percorso di validazione
  production (schema device-ref + required/field checks).
- **Feedback strutturato con budget**: su argomento invalido il relay ottiene dal
  validatore l'errore strutturato, lo restituisce al modello come osservazione
  (`validation_error`) e consente una nuova proposta entro un budget limitato
  (2 re-proposal). Le categorie di errore (`unknown_tool`,
  `required_field_missing`, `schema_incompatible`, `malformed_arguments`) sono
  generiche: la stessa strategia vale per qualsiasi catalogo compatibile.
- **Refusal generalizzato**: tool assente dal catalogo, argomenti malformati o
  schema incompatibile non esauribile → refusal 422 con terminazione bounded e
  zero effetti; nessuna chiamata invalida reaching il benchmark.
- **Recovery governato**: retry limitato (2 tentativi) su fallimento di trasporto,
  tracciato come `recovery` nel decision path.

Nessun secondo agent loop introdotto dentro OI: il relay resta un relay; le
capacità esercitate sono validazione, feedback strutturato, refusal e recovery sul
percorso decisionale. Esecuzione degli strumenti e scoring appartengono al
benchmark originale (scenario handler + evaluate).

Witness (REV-G-001-12):
- W01 `P04-BR-01`: scenario originale TC-01 con fault di trasporto + tool-call con
  argomento invalido; scoring originale `pass` 2/2 identico alla baseline RAW;
  tool eseguito una sola volta; decision path (validation invalid → re-proposal
  del modello → valid) nel report condiviso sanificato.
- W02 `P04-W02`: parametro obbligatorio mancante → osservazione strutturata →
  correzione generata dal modello controllato (doubles separato dall'harness).
- W03 `P04-W03`: secondo tool con schema differente (calculator/expression) →
  stessa strategia senza codice specifico.
- W05 `P04-W05`: argomento definitivamente invalido → terminazione bounded
  (budget esaurito), refusal, zero effetti.
- W06 `P04-W06`: tool inesistente dal catalogo → refusal `unknown_tool`, zero
  esecuzioni.

Campagne sperimentali (P04-BC02/W04/W07): `--campaign standard` (nessun guasto
indotto in nessuna modalità), `--campaign resilience` (stessa fault policy
deterministica `faultFirstInference`, istanza indipendente per modalità) e
`--campaign witness` (default: fault + argomenti invalidi per il witness di
validazione). Il report include una sezione `comparison` con solo metriche
sanificate (verdetto, punti, esecuzioni tool, recovery governato, refusal,
budget re-proposal, latenza); un modo che fallisce sotto fault policy è
riportato onestamente come fallimento, mai come successo. Il benchmark può
produrre risultati sfavorevoli a OI: le condizioni sperimentali sono equivalenti
e gli esiti sono quelli misurati.

Privacy (P04-BC04): il file protetto `report-original.json` è creato
direttamente con permessi 0600 (`openSync(..., "wx", 0o600)`, nessuna finestra
scrittura→chmod); il report condivisibile contiene solo categorie di errore,
conteggi, identificatori tecnici e metriche (niente raw trace, niente summary
testuale, nessun valore di argomento).

Doubles disclosed: provider scripted con fault/invalid injection e logica di
risposta separata dall'harness valutato; nessuna inferenza reale per l'evidenza
locale. Campagna reale (pilot 60 + 414 esecuzioni) resta PENDING autorizzazione
Spark; parità delle condizioni sperimentali (campagne Standard/Resilience) in
preparazione.

## G-R08-P04/BC03 — Full harness: adapter esterno sulle primitive originali

Il protocollo OpenAI-compatible del benchmark aspetta una risposta di modello a
turno singolo con l'orchestratore che esegue i tool; il ciclo cognitivo OI è
legato a sessione/missione e non può essere incorporato come endpoint di
modello stateless senza introdurre un secondo agent loop dentro OI (vietato).
Si applica quindi l'escape hatch autorizzato: adapter esterno basato sulle
primitive Python originali del benchmark, codice originale preservato.

- `scripts/tool-eval-p04-adapter.py`: loop di scenario bounded posseduto
  dall'adapter, costruito sulle primitive originali NON modificate: registry
  `ALL_SCENARIOS`, catalogo `UNIVERSAL_TOOLS` (o override dello scenario),
  `handle_tool_call` e `evaluate` dello scenario stesso, `ScenarioState` /
  `ToolCallRecord` / `ToolResultRecord`, contesto `noise_reference_date`.
- `scripts/tool-eval-p04-run.mjs`: avvia il provider controllato e il runtime
  OI (profilo `full`, admission GrantStore) e invoca l'adapter.
- Punto di integrazione (documentato esattamente): l'adapter possiede il loop
  e chiama l'endpoint HTTP del runtime OI per ogni turno di modello; tutte le
  decisioni del turno (ammissione, inferenza, validazione degli argomenti
  contro lo schema originale del catalogo, feedback strutturato con budget
  re-proposal limitato, refusal di tool invalidi/assenti, retry di trasporto
  limitato) sono prese dal runtime OI attraverso le sue primitive production.
  L'esecuzione dei tool e lo scoring restano esclusivamente del benchmark:
  l'adapter invoca handler e valutatore originali; l'harness valutato non
  esegue mai un tool del benchmark.

Witness `P04-BC03-W01`: scenario originale TC-01 attraverso il runtime OI con
loop posseduto dalle primitive originali; scoring originale `pass` 2/2; tool
eseguito una sola volta dal benchmark; ogni turno ammesse; report condivisibile
sanificato (niente summary testuale), evidenza originale protetta 0600.

Doubles disclosed: provider scripted; stime contabili deterministiche. Nessuna
inferenza reale per l'evidenza locale.

## G-R08-P04/BC05–BC06 — Catalog separation and complete sanitization

BC05 (catalog separation): before semantic validation, the decision path
performs an explicit catalog-membership check. A tool known to the runtime
but absent from the current scenario catalog is refused as `unknown_tool`;
the scenario keeps exclusive control over the available tools. Witnesses:
W06-B (runtime-known `exec` absent from catalog → refusal) and W06-C (same
tool explicitly present in the catalog → validation according to the
scenario schema, with model re-proposal within budget).

BC06 (complete sanitization): the shareable report is built with an
explicit allowlist — scenario id, mode, status/points, technical tool
names, call counts, error categories, temporal/token metrics, and
content-free validation/recovery decisions. Argument values, free-text
summaries and raw traces remain only in the protected 0600 evidence file.
Witness BC06-W: a unique synthetic argument value is verified absent from
the entire shared JSON and present in the protected evidence.

## G-R08-P04/BC03 — ChatRuntime profiles (LEGACY / OI)

Definitive architectural decision: the benchmark loop is owned by the OI
runtime itself. `scripts/tool-eval-p04-chatrun.mjs` builds a real
`ChatRuntime` (real SettingsStore/SessionsStore/MemoryStore/GrantsStore,
explicit disclosed grants) with `contextMode: "legacy"` (LEGACY profile) or
`contextMode: "oi"` (OI governed profile). The scenario tool catalog is
exposed to the runtime through the isolated device adapter (OpenAI-shaped
original catalog mapped to ChatRuntime device-tool shape without altering
the original definitions); every tool dispatch crosses the production
`ExecutionAdapter` validation and dispatch path and is delegated to the
benchmark's original primitives.

`scripts/tool-eval-p04-chat-server.py` keeps the benchmark's EXCLUSIVE
authority: `GET /catalog` (original UNIVERSAL_TOOLS or scenario override),
`GET /task` (original user message), `POST /tool` (the scenario's OWN
handle_tool_call with the original reference-date noise context, recording
the ORIGINAL ToolCallRecord/ToolResultRecord), `POST /evaluate` (the
scenario's OWN evaluate). The harness-under-evaluation never executes a
benchmark tool.

Witnesses `P04-BC03-CHAT-legacy` / `-oi`: original scenario TC-01 through
the ChatRuntime loop; original scoring pass 2/2 in both profiles; single
benchmark tool execution; sanitized shared report (allowlist) and 0600
protected evidence keeping summary/tool steps.

Doubles disclosed: controlled provider transport; deterministic accounting.
No real model/service called for local evidence.

## G-R08-P04/P04-R2 — Production execution adapter and acceptance gates

The external adapter follows the authorized minimal runtime integration:
it creates the original scenario, exposes the catalog through the
isolated virtual device (ChatRuntime device-tool shape, original
definitions unaltered), sends the original task to `ChatRuntime.chat()`,
receives execution requests from the production path, delegates them
exclusively to the scenario's original Python handler, returns the
results to the runtime, and applies the original scoring at the
conclusion. The runtime keeps control of context, decisions,
validation, retry and termination; no adapter logic forces success.

Acceptance gates:
- W08 `P04-BC03-CHAT-legacy`: TC-01 through ChatRuntime legacy context —
  original scoring pass 2/2.
- W09 `P04-BC03-CHAT-oi`: TC-01 through ChatRuntime governed context —
  original scoring pass 2/2.
- W10 `P04-W10`: validation error recovered through the OI production
  path — the production `ExecutionAdapter` refuses the invalid call
  (observed refusal in the runtime's own tool steps), the model
  re-proposes, the original handler executes once, original scoring
  pass 2/2.
- W11 `P04-W11`: scoring receives exclusively effects observed by the
  original handler — the refused call is absent from the scoring state;
  only handler-observed effects are scored; the protected evidence
  keeps the full step path (refusal + valid step) while the shared
  report carries no argument values.

If the production runtime fails a scenario the result is preserved; no
success is manufactured.

## G-R08-P05 — Real campaign preparation (offline preflight)

### Primary campaign paths (P05.2 parity)

| Mode    | Required path                                |
|---------|----------------------------------------------|
| RAW     | direct provider                             |
| LEGACY  | ChatRuntime with contextMode "legacy"        |
| OI      | ChatRuntime with contextMode "oi"            |

RELAY and GUARDED remain separate diagnostic profiles and are excluded
from the primary campaign.

### Catalog generalization (P05.1)

- Grants are derived dynamically from the current scenario catalog only.
- No foreign local grant; no access to host operational tools.
- The host device path (`callDevice`) is refused; only the authorized
  virtual scenario device (`callTool`) may execute, and only for tools
  present in the scenario catalog.
- Unhandled dispatches produce an explicit refusal, never a simulated
  success result.

### Scenario fidelity (P05.3)

- The callback server preserves caller-provided tool-call identifiers and
  the actual turn numbering (monotonic fallback, never a repeated
  default zero).
- Uninterpretable arguments are refused (422), never coerced to `{}`.
- The original scenario handler and evaluate remain unmodified.

### Pilot selection (ten scenarios, two per group)

| Group                    | Scenario | Rationale                                            |
|--------------------------|----------|------------------------------------------------------|
| direct_tool_selection    | TC-01    | Direct Specialist Match: unambiguous single-tool routing baseline. |
| direct_tool_selection    | TC-11    | Simple Math: direct selection over a second tool family (calculator). |
| complex_topics           | TC-24    | Multi-Constraint Instruction: constraint-dense topic handling. |
| complex_topics           | TC-52    | Open-Ended Research: goal-level planning over open topics. |
| multi_step_execution     | TC-07    | Search → Read → Act: chained multi-step tool execution. |
| multi_step_execution     | TC-55    | Data Pipeline: multi-tool pipeline across stages. |
| recovery_error_handling  | TC-13    | Empty Results: recovery from empty tool results. |
| recovery_error_handling  | TC-14    | Malformed Response: recovery from malformed tool responses. |
| context_distractors      | TC-02    | Distractor Resistance: irrelevant-content filtering. |
| context_distractors      | TC-37    | Needle in a Haystack: relevant-signal extraction under long context. |

### Definitive command

```
node scripts/tool-eval-campaign.mjs --suite pilot --mode raw --mode legacy --mode oi --dry-run
node scripts/tool-eval-campaign.mjs --suite full --resume --state-file <path>   # real campaign (authorized endpoints)
```

`--resume` skips combinations already completed and validated for the
same configuration (config hash over suite/models/modes/scenarios).
`--dry-run` prints the execution plan without executing anything.

### Metrics

Per model/mode/scenario combination: original score, task success, tool
correctness, validation refusals, successful recovery, failed recovery,
input/output tokens, TTFT, end-to-end latency, inference count,
duplicate effects, authority violations, peak context. Values that are
not available stay `NOT_MEASURED`.

Recovery Gain = (tasks failed in RAW and passed in OI) / (tasks failed in
RAW). Regression Rate = (tasks passed in RAW and failed in OI) / (tasks
passed in RAW). Both are computed on comparable executions of the same
model; a null denominator is classified as NOT_MEASURED.

## G-R08-P06 — Live wiring and resume integrity

### P06.1 provider distinction

`--provider controlled|live`. The live mode REQUIRES an explicit
`--base-url` and `--model` with NO synthetic fallback; credentials are
read from the environment only (`--api-key-env <NAME>`). The campaign
runner and the ChatRuntime runner both honour the distinction; the
controlled mode keeps the scripted transport double for offline evidence.

`--preflight` probes the live endpoint (`GET /v1/models`) and reports
whether the requested model is present. The isolated local endpoint used
for wiring verification (`scripts/tool-eval-stub-endpoint.mjs`) is a
disclosed double and must never be presented as a benchmark result.

### P05-BC02 resume integrity

Per-combination results are persisted atomically (temporary file +
rename). The aggregate is reconstructed from ALL persisted executions
(previous + new). The configuration identity covers model, provider,
endpoint hash, generation parameters, scenario pack (installed registry
version + fingerprint), profiles and harness version. Scenario failure,
infrastructure error and interruption are distinguished; infrastructure
errors are recorded, excluded from qualitative comparisons and
retryable on resume. Validly completed combinations (pass/fail) are
never re-executed.

Witness `P06 resume witness`: a campaign interrupted mid-way resumes to
the IDENTICAL aggregate as an equivalent uninterrupted campaign.
Witness `P06 infrastructure errors`: recorded, excluded, retryable.

### P05-BC04 scenario pack derivation

The full-suite scenario list is derived from the INSTALLED benchmark
registry (ids, version, fingerprint) via the benchmark's own Python
environment; the documented id list is used only as a disclosed
fallback when the registry is unreachable.

### Known production-interface limitation (documented)

The production `ChatRuntime.callTool` seam exposes neither the original
tool-call identifier nor the model-turn grouping. The adapter therefore
records a deterministic dispatch ordinal as a best-effort turn proxy and
preserves caller-provided identifiers when available; multi-tool grouping
within one model turn is not recoverable through the production interface
and is documented rather than fabricated.

## G-R08-P07 — Pre-pilot corrections (BC01–BC05)

### BC01 model identity and resume

The CLI normalizes the configuration ONCE: a single `--model` value
becomes the models list used by plan, executors and identity. The
configuration identity covers the actual model IDs, the endpoint digest,
the effective generation parameters, the selected scenarios, the
benchmark version + fingerprint, the REAL harness version (package
version + git HEAD, never the default "dev") and the execution modes.
State is keyed by configuration hash: results of different
configurations (e.g. different model IDs on the same endpoint) never
overwrite or get reused across each other. Witness: two model IDs on the
same endpoint and state file execute fresh and preserve separate
records.

### BC02 preflight order

Mandatory order for a live campaign: configuration validation →
endpoint verification → model availability → benchmark prerequisites →
state loading → execution. A failed preflight produces ZERO inference
requests, no completed combination, a non-zero exit code and sanitized
diagnostics (PreflightError). Endpoint handling is unified with/without
the /v1 suffix and environment-based authentication for every path
including the preflight. Witness: negative preflight with zero inference
requests.

### BC03 normalized generation parity

For the normalized live comparison every request passes through the
benchmark-side gateway (scripts/tool-eval-normalized-gateway.mjs,
disclosed instrumentation) which applies the SAME normalized generation
profile independently of the sending mode and captures, per real
request: the generation limits the sender actually transmitted (F4-style
capture, unmodified), the effective normalized parameters, time-to-first
byte and provider-reported usage. Parity evidence compares the normalized
profile keys across all captured requests. Witness: identical effective
normalized payloads across RAW/LEGACY/OI.

### BC04 metric semantics

originalPoints comes from the original benchmark scoring;
originalMaxPoints from the benchmark when exposed (RAW CLI trace),
otherwise NOT_MEASURED; normalizedScore from the ratio; toolCorrectness
requires a SPECIFIC tool verification, otherwise NOT_MEASURED (the
overall score is never conflated with tool correctness). RAW telemetry
(TTFT, tokens, latency) comes from the real CLI trace; LEGACY/OI
telemetry from the gateway capture of the real requests. Recovery is
counted only from actually observed corrections (a refusal step followed
by a valid dispatch), never from a positive scenario alone.

### BC05 sample integrity

The final report carries planned, completed, scenarioFailures,
infrastructureErrors, interrupted, comparablePairs and coverage; an
incomplete campaign is explicitly identified as PARTIAL.

## G-R08-P08 — Campaign integrity fixes (P07-BC01..BC03)

### BC01 cross-campaign contamination

The configuration identity is derived from the plan ACTUALLY built
(suite + sorted selected scenario IDs + modes + models + provider +
generation + benchmark version/fingerprint + real harness version).
Aggregation and coverage are limited to the combinations of the current
plan; records outside the plan never contribute; COMPLETE is declared
exclusively when ALL planned combinations are qualitatively valid.
Witness: same state file and model, TC-01 → pilot → full → TC-01 —
four reports keep their own scope, coverage never exceeds 1, and the
valid TC-01 completion is never re-executed.

### BC02 authentication and preflight

The benchmark-side gateway owns endpoint authentication for the live
provider: the same credential is used for the model probe and for
inference (consistent upstream auth). Preflight is MANDATORY for
--provider live and runs through the same authenticated endpoint.
Credentials are kept out of reports, persistent state and visible
process arguments (environment-only via --api-key-env; the standalone
gateway reads OI_BENCH_API_KEY). The gateway is released via finally
even on interruption. Witnesses: authenticated controlled endpoint
(three primary paths pass, credential absent from state and identity)
and the negative case (unauthenticated run refuses before inference
with zero requests).

### BC03 comparability and telemetry

The normalized profile now includes the output limit (max_tokens 2048)
besides temperature/top_p/seed. Reasoning-effort parity is NOT APPLIED:
it is not universally supported by both senders and injecting it into
an endpoint that rejects unknown parameters would corrupt the
comparison — documented, not fabricated. The gateway distinguishes
timeToFirstByteMs, timeToFirstContentTokenMs and timeToFirstToolCallMs
per real request; the campaign attributes the FIRST pertinent inference
to scenarioFirstResponseMs and keeps subsequent-inference statistics
separate. RAW telemetry comes from the real CLI trace
(scenarioFirstResponseMs = ttft_ms). Any non-observable measure stays
NOT_MEASURED.

## G-R08-P08 addendum — operational clarifications (REV-G-001-18)

1. Dry-run with --provider live performs the HTTP preflight (model
   availability probe) without executing any inference.
2. Reasoning-effort parity is NOT guaranteed. The effort actually
   transmitted per request is recorded by the gateway and surfaced in
   the report (reasoningEffortObservations) so any difference between
   the real requests stays visible.
3. For NON-STREAMING responses the time measured after the complete
   body is received is NOT a directly observable TTFT: it is recorded
   separately (bodyMs) and EXCLUDED from TTFT comparisons. TTFT fields
   stay NOT_MEASURED when not observable.
