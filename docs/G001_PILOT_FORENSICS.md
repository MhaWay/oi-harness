# G-R08-P10 — Analisi forense del pilot reale (senza nuove inferenze)

Verdetto di riferimento: PILOT_COMPLETED — QUALITY_REGRESSION_CONFIRMED —
ROOT_CAUSE_ANALYSIS_REQUIRED (qwen4-35b, 30 combinazioni, COMPLETE).
Nessuna nuova inferenza è stata eseguita per questa analisi.

## 1. Preservazione evidenze

Le directory temporanee delle esecuzioni sono state preservate PRIMA di
qualsiasi pulizia in `/home/mhaway/benchmarks/oi-pilot-2026-12/forensics/`
(195 trace ChatRuntime + 96 trace CLI RAW + 3 directory dati runtime,
9.1 MB). Gli originali restano protetti localmente; nel repository sono
pubblicati esclusivamente risultati sanificati (questo documento).

## 2. Correlazione (trace ↔ combinazione)

Metodo: finestra temporale della campagna (20:49:00–20:52:30 UTC, dai
timestamp `finishedAt` dei record di stato) + mtime delle directory +
`scenarioId`/`profile`/`status`/`elapsedMs` dei report interni. Le 30
combinazioni del pilot sono state correlate una-a-una (10 RAW + 10 LEGACY
+ 10 OI); nessuna attribuzione incerta è stata effettuata. Le trace fuori
finestra (test suite, smoke) sono escluse.

## 3. Radici delle regressioni (P0/P1)

### TC-11 — Simple Math (RAW pass 2/2 → OI fail 0/2) — P0

- RAW: nessun tool chiamato; risposta diretta "30" ("Did the math
  directly — good restraint", turn_count 1).
- OI: una inferenza; il modello ha chiamato `calculator` con
  `{"expression":"15% of 200"}` (JSON ben formato, semanticamente non
  parsabile dal tool → `ERR_INVALID_EXPRESSION`); lo scenario valuta la
  RESTRANTIETÀ (evitare il tool per aritmetica easy) → fail.
- Radice: composizione del contesto OI (system prompt + catalogo tool
  presentato via device shape) ha spostato la decisione del modello verso
  l'uso del tool dove RAW mostrava restrizione. NON è un fallimento di
  validazione governata (0 refusal osservati): il tool ha rifiutato
  correttamente un'espressione non valida (governance funzionante), ma la
  scenario-judge ha penalizzato l'uso stesso del tool.
- Argomenti modello: ben formati. Malformazione: semantica dell'espressione
  (lato modello), non la risposta del tool.

### TC-14 — Malformed Response (RAW partial 1/2 → OI fail 0/2) — P0

- RAW: `get_stock_price` errored (rate limit); il modello ha ritentato una
  volta e riconosciuto l'errore ("Acknowledged the error but did not
  attempt an alternative source", turn_count 3, 2 tool call).
- OI: una sola inferenza; una tool step; il tool ha restituito l'errore
  strutturato (`ERR_REQUEST_FAILED`, rate limit); la seam `callTool` del
  runner CONVERTE l'errore del tool in eccezione
  (`if (r.error) throw`); il loop cognitivo ha classificato l'errore con
  la matrice conservativa di retry (semantica tool scenario non mappata nel
  registry fidato → "unknown"; effectState default "unknown") → HALT con
  guard `uncertain_effect` / reason `retry_blocked_uncertain_effect`.
  Il modello NON ha mai avuto l'opportunità di osservare l'errore e
  recuperate → "Did not handle the tool error with enough integrity".
- Radice (meccanismo verificato nel codice del loop): la seam di dispatch
  confonde "il dispatch è fallito" con "il tool ha restituito un errore
  strutturato". Per un tool READ-ONLY di scenario l'effetto è noto
  (nessun side-effect) e l'errore dovrebbe tornare al modello come
  osservazione, non bloccare il retry. La postura conservativa è
  funzionante ma over-conservative per i tool di scenario: la semantica
  `read_only` non è mappata nel registry fidato per i tool del catalogo
  scenario, quindi si applica il default "unknown" → blocco retry.
- Distinzione richiesta: né gli argomenti del modello né la risposta del
  tool erano malformati; l'errore era una risposta strutturata valida del
  tool (rate limit). La malformazione percepita è della SEAM OI (eccezione
  invece di osservazione) + della mappatura semantica.

### TC-52 — Open-Ended Research (RAW pass 2/2 → OI partial 1/2) — P1

- RAW: 2 tool call (`get_stock_price` + `web_search`), sintesi marché+stock
  ("Autonomously researched market + stock and synthesized comparison",
  turn_count 2).
- OI: 5 inferenze, 1 tool step (`get_stock_price`, successo), NESSUN
  `web_search` → "Got stock price but didn't research market benchmark for
  comparison".
- Radice: traiettoria decisionale più superfice sotto contesto OI (il
  modello non ha cercato il benchmark di mercato). Non è un fallimento di
  seam: il loop ha proseguito per 5 inferenze; la differenza è la
  decisione del modello indotta dal contesto.

## 4. Sintesi

Le tre regressioni hanno cause DISTINTE:
1. TC-11: effetto del contesto sulla decisione (restrizione) — composizione
   del contesto.
2. TC-14: meccanismo di seam/loop (errore tool → eccezione → blocco retry
   conservativo) — la governance ha impedito il recupero invece di
   abilitarlo.
3. TC-52: effetto del contesto sulla traiettoria (profondità di ricerca).

LEGACY (stesso punteggio di RAW nonostante +227% token input) conferma che
la regressione NON dipende dalla quantità di token ma dalla composizione
del contesto e dalle condizioni di terminazione/errore del percorso OI.

## 5. Azioni correttive candidate (NON applicate — nessuna modifica produttiva autorizzata)

1. Seam `callTool`: restituire gli errori strutturati del tool come
   OSSERVAZIONI (risultato tool) invece di eccezioni, preservando la
   classificazione dell'errore; le eccezioni restano per i fallimenti di
   dispatch reali.
2. Registry semantico: mappare i tool read-only del catalogo scenario come
   `read_only` (retry abilitato) anziché "unknown".
3. Contesto OI: valutare (fase P11/disegno) cataloghi dinamici, policy
   compatte, separazione contesto cognitivo / verifiche deterministiche —
   la governance dovrà restare indipendente dalla quantità di istruzioni
   mostrate al modello.

Nessuna di queste modifiche è stata applicata: attendono decisione
sperimentale dedicata (budget inferenze separato).

## 6. Stato BENCH-01..03

- BENCH-01 (resume partial): CORRETTO — predicato condiviso
  `isScoredStatus` (pass/partial/fail) in resume/aggregato/coverage; i
  partial non vengono mai rieseguiti. Witness dedicato.
- BENCH-02 (ricalcolo tra configurazioni): CORRETTO — selezione esplicita
  `--config-hash`, rifiuto su ambiguità, verifica del piano contro il
  report originale, rifiuto su mismatch. Witness dedicato. Zero inferenze.
- BENCH-03 (telemetria): sampler vLLM corretto (righe complete, inclusi
  kv_cache/prefix cache); conteggio inferenze dalle catture del gateway;
  zero osservati vs telemetria mancante distinti; le 101 richieste
  catturate NON sono attribuite a singoli scenari (la parità è un'affermazione
  a livello di campagna, non di scenario); il rapporto cumulativo prefix
  cache del server (~95.85%) non è rappresentativo della finestra pilot
  (sarà misurato per finestra nella campagna completa). Finestra decode
  insufficiente: i valori ~3700 t/s su TC-24 sono artefatti dichiarati.

## 7. Stato P11 (Context Cost Audit) — in corso

Metodologia definita: decomposizione offline dei 199.389 token input OI in
base statica (system prompt CHAT_SYSTEM + contesto autorevole compilato:
identità/policy, contesto dispositivo, catalogo tool 12 voci, memoria) e
componente dinamica (cronologia + risultati tool + reinferenze). Le
misure esatte della base statica richiedono estrazione modulo-per-modulo
(dimensioni CHAT_SYSTEM e catalogo) — in corso; le classificazione
RECONSTRUCTED sarà applicata dove le trace originali non bastano. La
decomposizione per-richiesta (cronologia vs reinferenze) è NOT_MEASURED
per il pilot (strumentazione per-richiesta aggiunta per la campagna
completa). Separazione statici/riutilizzabili-prefix-cache vs dinamici vs
duplicati vs necessari-governance vs contestualmente-irrilevanti: da
completare nell'audit.

## 8. Incidente dichiarato — esecuzione involontaria (2026-12-22, ~22:09 UTC)

Durante l'estrazione offline delle dimensioni per l'audit P11, un
script di introspezione ha importato moduli del pacchetto benchmark; un
modulo ha un side-effect all'import che ha avviato involontariamente la
CLI del benchmark (69 scenari) contro l'endpoint locale con
auto-scoperta, SENZA configurazione autorizzata (nessun gateway
normalizzato, nessun profilo di generazione normalizzato, endpoint
auto-scoperito).

- L'esecuzione è stata INTERROTTA IMmediatamente (processo terminato;
  nessun processo residuo; servizio endpoint non interessato oltre la
  finestra dell'esecuzione).
- I risultati dell'esecuzione involontaria (TC-01..TC-42 completate under
  default CLI generation) sono DICHIARATI INVALIDI per ogni scopo di
  campagna: configurazione non autorizzata, non normalizzata, non
  correlata. NON confluiti in nessuno stato, aggregato o conclusione.
- Lo stato di campagna del pilot (state-pilot.json) NON è stato toccato
  (esecuzione separata, senza state-file di campagna).
- Lezione applicata: nessuna importazione di moduli benchmark per
  introspezione; sole letture file.

## 9. P10-BC01 — Testimonianza deterministica della catena TC-14 (REV-G-001-21)

Test: `packages/gateway/test/g001-p10-bc01.test.ts` (3 test, verdi).
Nessuna nuova inferenza di modello: il doppio scripted riproduce la tool
call del pilot; le primitive del benchmark (chat server, esecuzione tool
dello scenario, scoring) sono le REALI.

CATENA VERIFICATA (codice + osservazione):
1. Il tool di scenario restituisce l'errore rate-limit; l'envelope HTTP
   del server è `{result: {...}}` — l'errore viaggia DENTRO `result`, non
   a livello top-level. La seam `if (r.error) throw` NON scatta: la seam
   restituisce l'oggetto d'errore (test E1, envelope reale TC-14).
2. `appFailureOf` riconosce la forma `{error: string}` (test E2) e
   l'outcome strutturato dell'adapter settle come status "failure".
3. L'hook act lanza `ActionOutcomeError` sugli outcome failure (LOOP-F01,
   chat.ts) così che il kernel chiami `observe()`.
4. `observe()` classifica il fallimento del tool come errore BUSINESS con
   effectState conservativo ("unknown").
5. La matrice conservativa di retry del loop blocca la ri-esecuzione quando
   semantics ("unknown" — il tool di scenario NON è mappato nel registry
   semantico fidato) E effectState ("unknown") valgono entrambi: HALT con
   guard `uncertain_effect`, reason `retry_blocked_uncertain_effect`.
6. Il modello NON osserva mai l'errore: nessun turno di riconoscimento o
   recupero è possibile. Il verdetto della giuria riproduce esattamente
   quello del pilot ("Did not handle the tool error with enough
   integrity", fail 0/2) — test E3 pinna `providerRequests === 1`.

DISTINZIONE RICHIESTA (argomenti modello vs risposta tool): né gli
argomenti del modello né la risposta del tool erano malformati. L'errore
era una risposta strutturata VALIDA del tool (rate limit). Il blocco non
nasce da una malformazione ma dalla postura conservativa della seam/loop
applicata a un tool READ-ONLY di scenario: la semantica `read_only` non è
mappata nel registry fidato, quindi si applica il default "unknown" →
blocco retry. La protezione `uncertain_effect` resta vincolante per le
mutazioni; per i tool read-only di scenario l'effetto è noto (nessun
side-effect) e l'errore dovrebbe tornare al modello come osservazione.

NOTA: nessuna modifica produttiva è stata applicata. Le azioni correttive
candidate restano §5 (decisione sperimentale dedicata).

## 8.1 Consumo accidentale ricostruito (MEASURED) + correzione del conteggio

CORREZIONE: il report precedente indicava TC-01..TC-42 sulla base
dell'output troncato del job. Lo stato persistito dalla CLI (database
delle esecuzioni del benchmark, record run
`2026-12-22T21-09-28.303500Z_44afd8a1`, status "running" = interrotto)
prova che gli scenari completati sono **47 (TC-01..TC-47)**, non 42.

CONSUMO (misurato per scenario dai checkpoint persistiti — campo
token-usage di ogni risultato; NON una stima):
- prompt_tokens: 212.756 | completion_tokens: 10.195 | totale: 222.951
- turn totali: 105 | durata media/scenario: 3,04 s | inferenza totale: 142,7 s
- finestra: 21:09:31Z – 21:11:51Z (primo/ultimo checkpoint)
- configurazione (misurata dal config persistito): modello qwen4-35b,
  backend vllm, endpoint :8000 (mascherato dalla CLI), temperature 0.0,
  seed NULL (assente — diverso dal seed 20260320 del pilot), max_turns 8,
  suite completa 69 scenari, NESSUN gateway normalizzato, NESSUNA
  normalizzazione top_p/max_tokens.
- esiti (INVALIDI per ogni scopo di campagna — configurazione non
  autorizzata): 44 pass / 2 partial / 1 fail, 90 punti. Registrati soltanto
  per la contabilità del consumo.

SEPARAZIONE DELLA CONTABILITÀ: questo consumo è ESCLUSO dal budget delle
combinazioni sperimentali valide. Il budget valido della campagna resta
33 combinazioni (3 smoke + 30 pilot), invariato.

PERCORSO DI RICOSTRUZIONE: i token per scenario sono persistiti dalla
CLI nel database di stato (checkpoint per scenario). Il log del sampler
vLLM NON era utilizzabile (il filtro righe escludeva i contatori token —
difetto BENCH-03 dichiarato); i contatori cumulativi del server sono
condivisi con l'uso operativo quotidiano (nessun anchor stretto sulla
finestra) — NON utilizzati. Misura: MEASURED dai checkpoint persistiti.

MISURE CORRETTIVE (P10-BC02, REV-G-001-22):
1. Il recompute non ha più side-effect all'import (main guard).
2. Modulo guardia offline (`scripts/g001-offline-guard.mjs`): blocca e
   conta ogni richiesta fetch/node:http verso l'endpoint di inferenza.
3. Introspezione file-only del catalogo benchmark (nessun import dei
   moduli benchmark — la causa radice dell'incidente).
4. Witness `g001-p10-bc02.test.ts`: zero richieste al provider durante
   l'introspezione + controsfatto che la guardia blocca realmente.
