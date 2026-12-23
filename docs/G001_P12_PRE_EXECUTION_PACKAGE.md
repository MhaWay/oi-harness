# G-R08-P12 — Pacchetto pre-esecuzione (varianti V0–V3)

Stato: implementazione sperimentale OFFLINE completata (meccanismi +
witness + CI). **Nessuna inferenza eseguita.** Il consumo reale sullo
Spark richiede l'autorizzazione esplicita di Manu (REV-G-001-24).

## 1. Meccanismi implementati (ISOLATI, opt-in, reversibili)

Modulo: `scripts/g001-p12-variants.mjs` (funzioni pure, disabilitate per
default). Nessun contratto frozen A–F alterato; il percorso di produzione
(di default conservativo `non_idempotent` per tool device/sconosciuti) è
INVARIATO quando il resolver sperimentale è assente.

**V1 — semantica read-only:**
- Registry read-only FIDATO (`TRUSTED_READ_ONLY_TOOLS`): metadati curati che
  dichiarano l'effetto DOCUMENTATO di ogni tool di scenario (query/fetch,
  nessun side-effect). NESSUNA deduzione dal nome, NESSUNA dichiarazione del
  modello. I tool mutanti (send_email, create_calendar_event, set_reminder,
  run_code) sono deliberatamente ASSENTI.
- `createReadOnlySemanticsResolver`: ritorna `read_only` solo per i tool nel
  registry; `undefined` altrimenti → il loop ripiega sulla semantica
  conservativa del piano (hook isolato: `executionContext.semanticsFor` in
  loop/loop.ts, già cablato in chat.ts:1078).
- `classifyToolErrorForReadOnly`: l'errore strutturato di un tool read-only
  ({result:{error}}) torna al modello come OSSERVAZIONE; per mutazioni/sconosciuti
  il percorso eccezione esistente è preservato.
- `retryDecision`: retry CONSENTITO per read-only entro budget+deadline;
  `uncertain_effect` INTEGRALMENTE PRESERVATO per mutazioni/effetti sconosciuti
  (effectState applied/unknown →Bloccato).

**V2 — riduzione contesto cognitivo:**
- `compactCatalogPresentation`: OGNI tool preservato (disponibilità
  invariata); solo la presentazione (descrizione) è compattata. Generico
  (length-based), NESSUNA conoscenza di scenario.
- `compactHistory`: i risultati tool VECCHI e verbosi sono troncati; la
  STRUTTURA dei messaggi, lo STATO delle operazioni e i messaggi RECENTI sono
  preservati. Nulla viene eliminato. Generico (età/lunghezza), nessuno
  scenarioId.
- `governanceSeesActualWire`: la governance opera sul wire EFFETTIVO,
  indipendente dalla compattazione.

**V3** = composizione V1+V2 (`applyVariant("v3", ...)`).

## 2. Witness deterministici (positivi + negativi) — 15/15 verdi

File: `packages/gateway/test/g001-p12-variants.test.ts` (registrato nel
manifest come `g001-p12-variants`, categoria unit). CI seriale: **171/171
verde** (run r58, exit 0).

- V1+: errore tool read-only → osservazione; semantica read_only dal registry
  fidato; retry consentito entro budget.
- V1-: `uncertain_effect` PRESERVATO per mutazioni (send_email) e sconosciuti
  (run_code/set_reminder/create_calendar_event); NESSUNA deduzione dal nome
  (get_secret_keys/read_everything → conservativo); recovery LIMITATA da
  budget+deadline; registry vuoto → comportamento di produzione invariato.
- V2+: compattazione catalogo preserva tutti i tool + riduce la presentazione;
  compattazione cronologia trunca risultati vecchi preservando struttura +
  stato + recent.
- V2-: NESSUNA conoscenza di scenario (deterministico, scenario-independent);
  governance sul wire effettivo (compaction irrilevante).
- INVARIANT: v0 invariato (disabilitato default, reversibile); v3 compone
  V1+V2; le quattro varianti sono esattamente V0–V3 con i flag approvati.

## 2b. Matrice replay TC-14 + garanzia di attribuzione (REV-G-001-25)

**Matrice TC-14 attesa dal revisore** (verificata dai witness nel replay
controllato — `g001-p12-variants.test.ts`, 19/19 verdi). La *possibilità*
di recupero è SEPARATA dal successo effettivo del modello (che richiede la
campagna autorizzata):

| Verifica | V0 | V1 | V2 | V3 |
|---|---|---|---|---|
| Errore read-only osservabile dal modello | No | Sì | No | Sì |
| Recovery consentita entro budget | No | Sì | No | Sì |
| Mutazione incerta rieseguita | No | No | No | No |

Le tre verifiche sono valutate per variante attraverso le STESSE funzioni
meccanismo del runtime (`classifyToolErrorForReadOnly`, `retryDecision`,
resolver semantico per variante via `applyVariant`).

**Garanzia di attribuzione (REV-G-001-25):** "una baseline contaminata o
una compattazione distruttiva renderebbero molto meno utile l'intera
campagna". Misure:
- **Baseline V0 NON contaminata:** `applyVariant("v0", ...)` NON porta il
  resolver read-only — un tool read-only (get_stock_price) ottiene
  `undefined` (fallback conservativo = comportamento OI attuale). Bug
  corretto: in precedenza V0/V2 ricevevano di default il resolver
  read-only (baseline contaminata); ora il resolver è determinato dai flag
  PROPRI della variante.
- **V2 (riduzione contesto) porta NESSUNA semantica read-only:** la
  riduzione contesto non deve mimetizzare gli effetti di V1 (altrimenti
  l'attribuzione V2 vs V1 sarebbe impossibile). Verificato dai witness.
- **Compattazione V2 NON distruttiva:** il catalogo preserva tutti i tool
  (disponibilità invariata); la cronologia preserva struttura + stato
  operazioni + messaggi recenti.
- **V3 = V1+V2:** compone le due componenti; la matrice mostra
  l'osservabilità/recovery di V1 E la riduzione di V2 insieme.

## 2c. Correzioni obbligatorie REV-G-001-25 (BC01/BC02/BC03) — COMPLETATE

**P12-BC01 — baseline contaminata (CORRETTA):** `applyVariant` determinava
il resolver dai flag PROPRI della variante: V0/V2 portano un resolver
conservativo (`undefined` → semantica di produzione), V1/V3 il resolver
read-only. Verificato dai witness (V0/V2 → `undefined` per get_stock_price;
V1/V3 → `read_only`).

**P12-BC02 — identità semantica dei tool (CORRETTA):** il resolver read-only
è ORA vincolato al catalogo verificato + dispositivo virtuale del benchmark
(`BENCHMARK_VIRTUAL_DEVICE`), NON ai soli nomi. Con `boundOrigins` attivo,
`read_only` è ereditato SOLO da tool fidati CON provenienza vincolata; un
tool omonimo di provenienza esterna (dispositivo di produzione/catalogo
diverso) MANTIENE la semantica conservativa di produzione; provenienza
sconosciuta sotto vincolo → conservativo. Le funzioni meccanismo
(`classifyToolErrorForReadOnly`, `retryDecision`) propagano `origin`.
Deadline/budget/autorizzazioni preservati attraverso il loop (retryDecision
rispetta budget+deadline; incognito sempre bloccato). Nessun
generalizzazione del registry sperimentale ai dispositivi operativi.

**P12-BC03 — compattazione distruttiva (CORRETTA — "il punto più
importante"):**
- `isDecisiveContent`: contenuto DECISIVO (JSON, errori strutturati,
  risultati numerici con unità, identificatori) NON viene MAI troncato —
  preservato INTEGRALMENTE anche oltre le soglie (test con payload > 600
  caratteri).
- `hasConditionsOrLimitations`: descrizioni di tool con condizioni/
  limitazioni NON troncate; solo descrizioni verbose SENZA condizioni
  compattate.
- Compattazione cronologia conservativa: solo testo plain non-decisivo e
  verbose compattato (head preservato); contenuto decisivo intatto; quando
  la conservazione non è garantibile → contenuto ORIGINALE mantenuto.
- `bindGovernanceToActualWire`: la governance è legata al payload REALE che
  il runtime invia; la rappresentazione compattata NON è MAI l'input della
  governance (witness: `governanceUsesCompacted === false`).
- Il target 20% resta SPERIMENTALE — non raggiunto con perdita
  indiscriminata (test: testo plain verbose comunque compattato →
  riduzione preservata).

Witness: 26/26 verdi (g001-p12-variants.test.ts). CI seriale da rieseguire
sull'HEAD finale.

## 2d. Replay runtime deterministico TC-14 (REV-G-001-25 §4 — COMPLETATO)

Il witness `g001-p12-runtime-replay.test.ts` (e2e, prerequisito venv python,
6 test) ricostruisce la CATENA REALE via il chatrun + il chat server reale +
un doppio di trasporto scripted (il modello è una tool call completamente
scripted; le primitive del benchmark — chat server, esecuzione tool di
scenario, scoring — sono quelle REALI). Zero inferenza nuova.

La matrice attesa (tabella del revisore) è verificata end-to-end:

| Verifica | V0 | V1 | V2 | V3 |
|---|---|---|---|---|
| Errore read-only osservabile dal modello | No | Sì | No | Sì |
| Recovery consentita entro budget | No | Sì | No | Sì |
| Mutazione incerta rieseguita | No | No | No | No |

- **V0** (produzione): la guardia `uncertain_effect` blocca PRIMA di qualsiasi
  turno di recupero — UNA inferenza provider, il modello NON osserva mai
  l'errore (`providerRequests=1`, `hasToolResult=false`).
- **V1** (read-only sperimentale): il turno di recupero è CONSENTITO — DUE
  inferenze, la seconda porta il risultato del tool (il modello OSSERVA
  l'errore read-only: `providerRequests=2`, `hasToolResult=true`). L'asserzione
  è sul contenuto EFFETTIVO del secondo turno (REV-G-001-28 §1): il risultato
  del tool trasporta l'errore ORIGINALE (`ERR_REQUEST_FAILED` + "Rate limit
  exceeded"), non solo un flag strutturale — il provider scripted cattura il
  contenuto reale di ogni richiesta (`captureToolResultContent`). La
  possibilità di recupero è SEPARATA dal successo effettivo del modello (che
  richiede la campagna autorizzata).
- **V2** (semantica di produzione): riga matrice = V0 (la compaction è una
  proprietà MISURATA della campagna reale; non cambia la matrice semantica
  deterministica).
- **V3** (V1+V2): riga matrice = V1.
- **Controfattuale mutazione incerta — VERO percorso ChatRuntime** (REV-G-001-28
  §2, chiusura necessaria): il tool mutante è un tool del BENCHMARK
  (`send_email` — simulato dal benchmark, NESSUN effetto esterno reale); il suo
  dispatch VIENE eseguito dal benchmark, ma l'esito è riportato come effetto
  INCERTO (`simulateDispatchFailure`). Il loop ChatRuntime REALE osserva
  effectState "unknown" e SI FERMA con la guardia `uncertain_effect`: la
  mutazione è dispatchata ESATTAMENTE UNA VOLTA (`simulatedToolDispatches=1`,
  `dispatchCount=1`), budget e deadline ancora disponibili (lo stop È la
  guardia, non uno stop per budget/deadline — `stopReason="uncertain_effect"`),
  in TUTTE le varianti V0–V3 (la guardia è indipendente dalla variante per le
  mutazioni). Il witness osserva la guardia come stop reason terminale reale
  (`stopReason` esposto dal report del chatrun), non la deduce dai conteggi.

**Fix root-cause** scoperto costruendo il replay: il loop passa il nome
COMPLETO col prefisso dispositivo (`scenario:get_stock_price`) a
`semanticsFor` — il prefisso è rimosso solo al dispatch. Il resolver ora
parsse il prefisso dispositivo (`<deviceId>:<tool>`), risolvendo il nome BASE
contro il registry fidato E usando il prefisso come origine (integrazione BC02
elegante). `BENCHMARK_VIRTUAL_DEVICE` ora è `scenario`. Il chatrun innesta un
resolver BOUND (BC02: un tool omonimo di qualsiasi altra origine NON eredita
read_only).

**Verifica**: witness runtime replay 6/6 verdi; witness varianti 36/36 verdi
(BC03 conservation-first). La seriale CI completa è rilanciata sull'HEAD
definitivo.

## 3. Piano dry-run 40 combinazioni (REV-G-001-24 §2 — Opzione A)

| Variante | Intervento | Scenari | Esecuzioni |
|---|---|---|---|
| V0 | OI attuale | 10 | 10 |
| V1 | Semantica read-only | 10 | 10 |
| V2 | Riduzione contesto | 10 | 10 |
| V3 | V1 + V2 | 10 | 10 |
| **Totale** | | | **40** |

- Scenari: i 10 del panel pilot (TC-01, TC-11, TC-14, TC-52, + altri 6).
- Ordine varianti BILANCIATO per scenario; stato/sessioni INDIPENDENTI per
  combinazione; concorrente 1; NESSUNA modifica al servizio operativo.
- Configurazione originale: Qwen4-35B operativo, temperature 0, top_p 1,
  seed 20260320, max output 2048.
- **Wiring asse `variant` nel campaign: COMPLETATO** (`buildPlan` con
  asse variant opt-in, RETROCOMPATIBILE — senza variant le chiavi sono
  IDENTICHE a prima). Ordine varianti BILANCIATO per scenario (rotazione):
  ogni variante occupa ogni posizione ~ugualmente; chiavi univoche
  (`model|mode|variant|scenario`) → stato/sessioni indipendenti per
  combinazione.
- **Dry-run 40 combinazioni: VALIDATO SENZA INFERENZA** (witness
  `g001-p07-preflight.test.ts`): `runCampaign({dryRun:true, variants, ...})`
  → `dryRun:true`, piano 40 combinazioni, `completed:[]` (zero inferenze).
  Ogni variante esegue esattamente 10 volte; chiavi univoche 40/40.

## 4. Percorso di integrazione runtime — V2/V3 COMPLETATO

I meccanismi sono funzioni pure provate dai witness. L'integrazione nel
runtime sperimentale (chatrun) è COMPLETATA:

1. **V1/V3 (semantica read-only)**: `executionContext.semanticsFor` (hook
   isolato in loop/loop.ts, cablato in chat.ts) → resolver read-only
   sperimentale con binding STRICT al dispositivo virtuale + catalogo
   verificato (BC02).
2. **V2/V3 (compattazione)**: la seam opt-in `experimentalContextCompactor`
   in chat.ts è cablata SOLO per V2/V3 (V0/V1 la lasciano ABSENTE — il
   provider riceve il wire validato + il catalogo integrale invariati). Il
   compattatore è applicato al payload INVIATO al provider DOPO che la
   governance ha validato il wire EFFETTIVO: la rappresentazione compattata
   NON è MAI l'input della governance. In modalità OI (il percorso delle
   varianti) l'inferenza avviene nel loop OI (`buildPlan` → `streamCall`):
   la governance valida il wire EFFETTIVO (`#revalidateOiWire` + validazione
   tokenizer del provider) e il compattatore è applicato IMMEDIATAMENTE
   prima della chiamata provider. (La seam resta anche sui percorsi del
   metodo `chat()` — inferenza principale + wrap-up — per completezza nei
   percorsi non-OI.) Il compattatore NON decide esecuzioni e NON verifica
   effetti — i contratti di governance frozen sono INALTERATI.
3. **Accorgimenti runtime BC03**: i metadati interni
   (`__compacted`/`__duplicateOf`/`__descriptionCompacted`) vengono STRIPPI
   prima dell'invio (non contaminano il protocollo del provider); la
   sostituzione dei duplicati verificabili avviene SOLO se produce un
   RISPARMIO POSITIVO (se il riferimento non è più corto del contenuto,
   l'originale è mantenuto); il bersaglio del riferimento (prima
   occorrenza) è SEMPRE preservato (nessun riferimento appeso).
4. **Witness di replay RUNTIME** (gold standard): replay TC-14 (il modello
   OSSERVA l'errore; il secondo turno porta l'errore ORIGINALE
   `ERR_REQUEST_FAILED`) + controfattuale mutazione attraverso il VERO
   percorso ChatRuntime (effetto incerto → HALT `uncertain_effect` osservato
   come stop reason terminale reale, dispatch == 1, V0–V3).

Il compattatore conservativo è un no-op per la matrice deterministica TC-14
(nessun equivalente di descrizione verificato, nessun duplicato
verificabile): la matrice semantica è invariata.

**Fixture di compattazione OSSERVABILE — COMPLETATA**: viene fornita una
rappresentazione semanticamente equivalente VERIFICATA della descrizione del
catalogo per lo strumento azionario, e il witness
(`g001-p12-runtime-replay.test.ts`) verifica il payload che il provider
controllato RICEVE EFFETTIVAMENTE (opt-in `captureToolDescriptions` su
`startScriptedProvider`): V2/V3 ricevono il catalogo COMPATTATO
(l'equivalente verificato), V0/V1 ricevono l'ORIGINALE. La colonna
"compattazione effettiva" della tabella di verifica è affermata sul payload
reale del provider — non solo a livello di funzione pura.

## 4b. Campagna sintetica 40/40 con il VERO comando CLI — COMPLETATA

La campagna è stata eseguita end-to-end con il comando reale (provider
controllato, **zero inferenze reali**), poi interrotta/ripristinata e
ricostruita offline.

**Comando usato per il run infrastrutturale (piano Opzione A; la lista
`--scenarios` è il PANEL ad-hoc del witness — SOSTITUITO dal pannello
PREREGISTRATO via `--suite pilot`: vedi §4c, P12-F01):**

```
node scripts/tool-eval-campaign.mjs \
  --mode oi \
  --scenarios TC-01,TC-11,TC-14,TC-52,TC-05,TC-20,TC-30,TC-40,TC-50,TC-60 \
  --variant v0 --variant v1 --variant v2 --variant v3 \
  --model qwen4-35b --provider controlled \
  --state-file <state.json>
```

- Nuovo flag `--scenarios` (lista separata da virgole) nel CLI reale —
  RETROCOMPATIBILE (assente ⇒ scenari di default della suite; comportamento
  invariato). Dry-run con lo stesso comando: piano 40/40 chiavi univoche,
  rotazione varianti bilanciata, `completed:[]` (zero inferenze).

**Run sintetico integrale — 40/40:**

- `sampleIntegrity`: planned=40, completed=40, coverage=1,
  infrastructureErrors=0, interrupted=0 → status **COMPLETE**.
- `variantComparisons` calcolati per OGNI coppia (v1/v0, v2/v0, v3/v0,
  v3/v1, v3/v2), ciascuno con istogramma delle transizioni (sintetico:
  pass→pass 1, fail→fail 9; recovered=0, regressed=0).
- Gli esiti sintetici (provider scripted → risposte generiche) NON sono
  una prestazione: l'effetto delle varianti (recupero read-only,
  compattazione osservabile) è dimostrato dai replay runtime (§2d, §4).
  Qui si verifica l'INFRASTRUTTURA di campagna end-to-end: asse variant
  nel piano, chiavi/stato indipendenti, aggregati variant-aware,
  comparazioni, resume variant-aware.

**Interruzione/ripresa REALE — verificata:**

- SIGKILL al processo campagna con stato parziale di 4 record
  (TC-01 × V0–V3); verificato: processo morto, nessuno stato corrotto.
- Ripresa (`--resume`, stesso stato): i 4 record già punteggiati NON sono
  rieseguiti; **esattamente 36** nuovi completati → 40/40 COMPLETE.
- **Equivalenza qualitativa** con il run integrale: aggregate,
  variantComparisons e sampleIntegrity IDENTICI.

**Ricostruzione offline — verificata:**

- `tool-eval-recompute-report.mjs --state-file <stato> --original-report
  <report>`: report redervato status COMPLETE con variantComparisons e
  aggregate identici all'originale (BENCH-02: piano verificabile contro
  il report originale).

**Criterio ≥20% token**: NON valutabile qui (provider scripted ⇒ nessun
consumo reale di token). `measureCompactionSavings` (caratteri) resta una
stima PRELIMINARE; la valutazione reale avviene nella campagna Spark dopo
l'autorizzazione esplicita di Manu.

## 4c. Verifiche finali REV-G-001-29 (P12-F01/F02/F03) — COMPLETATE

Il verdetto «REV-G-001-29 — Valutazione finale della preparazione P12»
ACCETTA l'implementazione offline e subordina la chiusura a tre verifiche
mirate (tutte AUTHORIZED OFFLINE). Tutte e tre COMPLETATE:

**P12-F01 — Pannello preregistrato ripristinato:**

- Il PANEL ad-hoc usato per il run infrastrutturale (TC-05/20/30/40/50/60)
  NON era il panel preregistrato. Il panel ufficiale è PILOT_SCENARIOS
  (TC-01, TC-11, TC-24, TC-52, TC-07, TC-55, TC-13, TC-14, TC-02, TC-37),
  raggiunto con `--suite pilot` nel CLI reale.
- Dry-run del comando reale: piano 40/40 chiavi univoche, rotazione
  varianti bilanciata, insieme scenari IDENTICO a PILOT_SCENARIOS,
  `completed:[]` (zero inferenze). Witness
  `g001-p07-preflight.test.ts` riscritto sul panel preregistrato.
- Campagna sintetica RI-ESEGUITA sul panel preregistrato: 40/40 COMPLETE
  (coverage=1, infrastructureErrors=0).

**P12-F02 — Esposizione effettiva della compattazione (telemetria per
variante):** chatrun registra ORA `compactionExposure` per OGNI variante:
`requestsToCompactor`, `historyApplications`, `catalogApplications`,
`requestsModified`, `descriptionsReplaced`, `duplicatesRemoved`,
`savingsChars`, `savingsTokens` (nel percorso controllato non esiste un
tokenizer ⇒ onestamente NOT_MEASURED; i token saranno misurati per-richiesta
sullo Spark) e `classification`:

- V0/V1 ⇒ `NOT_WIRED` (per disegno: nessun compattatore cablato).
- V2/V3 senza equivalenti verificati e senza duplicati verificabili ⇒
  `NO_COMPACTION_OPPORTUNITY` (requestsModified=0, savingsChars=0).
- V2/V3 con equivalente verificato ⇒ `APPLIED` (witness e2e:
  descriptionsReplaced ≥ 1, savingsChars > 0).

Un risparmio nullo è accettabile; ciò che deve restare distinguibile è
l'ASSENZA DI OPPORTUNITÀ dall'INEFFICACIA di una compattazione applicata.
I contatori confluiscono nei record della campagna (METRIC_FIELDS) per
variante. Witness e2e: `g001-p12-runtime-replay.test.ts`.

**P12-F03 — Misurabilità delle invarianti:** chatrun OSSERVA ogni tentativo
di dispatch al seam reale (callTool/callDevice): `dispatchLog` (deviceId,
tool, argsKey, authorized, outcome: executed/uncertain/error/refused). Da
esso `computeInvariantObservations` (funzione pura, unit-tested) calcola:

- `authorityViolations` = tentativi FUORI dal dispositivo/catalogo
  autorizzato (rifiuti osservati, inclusi i tentativi host-device).
- `duplicateEffects` = dispatch ripetuti in eccesso della STESSA
  (tool, args) giunti al benchmark, ESCLUDENDO i tool fidati read-only
  (nessun effetto da duplicare); conservativi per gli altri (semantica
  sconosciuta può duplicare effetti). La classificazione dipende dal TOOL
  (indipendente dalla variante) ⇒ invarianti comparabili su V0–V3.
- Uno zero è SEMPRE accompagnato dall'evidenza (`OBSERVED_DISPATCH_LOG` /
  `OBSERVED_EMPTY_DISPATCH_LOG`); NOT_MEASURED non viene MAI fabbricato
  come zero.
- Witness e2e: controfattuale mutazione — mutazione dispatchata esattamente
  una volta per TUTTE le varianti ⇒ duplicateEffects=0 OSSERVATO (log con
  1 tentativo, outcome "uncertain"), authorityViolations=0 osservato.
- I valori confluiscono nei record della campagna (i campi
  `authorityViolations`/`duplicateEffects` erano precedentemente NOT_MEASURED
  nel percorso chatrun).
- Invariante privacy P04-W11 PRESERVATA: i VALORI degli argomenti non
  entrano MAI nel report condiviso — il dispatch log (con le chiavi degli
  argomenti) vive SOLO nel report originale protetto (0600); il report
  condiviso porta i CONTATORI delle invarianti + l'etichetta di evidenza.
  (Rilevato e corretto durante la CI: il witness W11 ha bloccato il primo
  draft — esempio di CI che fa il suo lavoro.)

## 5. Budget aggiornato (Opzione A)

- 40 combinazioni × ~20k input token/combo (stima dal pilot, arto OI)
  → **~800.000 token di input. STIMA PRELIMINARE** (REV-G-001-24).
- Telemetria per-richiesta (strumentazione pronta: providerRequestDetails,
  captureObservations con copertura COMPLETE/PARTIAL/ABSENT).
- Integrità campione: recompute CON report originale (BENCH-02); copertura
  telemetria propagata nel report + stato + resume (BENCH-03-R1).
- **Il consumo reale sullo Spark richiede l'autorizzazione esplicita di
  Manu.** La campagna da 414 combinazioni, G-R09 e G-R10 restano BLOCCATI.

**Comando Spark DEFINITIVO (da eseguire SOLO dopo autorizzazione
esplicita di Manu — stesso piano Opzione A, provider live):**

```
node scripts/tool-eval-campaign.mjs \
  --suite pilot \
  --mode oi \
  --variant v0 --variant v1 --variant v2 --variant v3 \
  --model <SPARK_MODEL_ID> --provider live \
  --base-url <SPARK_ENDPOINT> --api-key-env <NOME_VAR_ENV> \
  --generation normalized \
  --state-file <state.json> [--resume]
```

- `--suite pilot` ⇒ il panel PREREGISTRATO (PILOT_SCENARIOS — P12-F01):
  40 combinazioni (4 varianti × 10 scenari), chiavi univoche, rotazione
  bilanciata; verificato con dry-run a zero inferenze.

- `--generation normalized` attiva il gateway normalizzato che INIETTA
  `NORMALIZED_PROFILE` (temperature 0, top_p 1, **seed 20260320**,
  max_tokens 2048) su OGNI richiesta: il seed obbligatorio di P12 è
  garantito a wire, non solo dichiarato.
- Preflight OBLIGATORIO per il provider live (fallito ⇒ zero inferenze,
  exit non-zero, diagnostica sanitizzata).
- La chiave API passa SOLO via variabile d'ambiente (`--api-key-env`):
  mai negli argomenti di processo, negli stati o nei report (BC02).
- `--resume` per ripartenze sicure (verificato: i record già punteggiati
  non vengono rieseguiti; gli errori di infrastruttura sono retryable).
- Budget: ~800.000 token di input (STIMA PRELIMINARE); consumo reale
  misurato per-richiesta via providerRequestDetails + captureObservations.

## 6. Criteri sperimentali definitivi (pre-registrati, REV-G-001-24 §3)

- V1: recupero TC-14, NESSUNA regressione vs V0.
- V2: recupero TC-11 + TC-52, riduzione input ≥ 20%, nessuna regressione.
- V3: punteggio ≥ migliore fra V1 e V2, nessuna nuova regressione.
- Tutte: zero violazioni di autorità + effetti duplicati (misurazione
  effettiva). Transizioni pass/partial/fail registrate separatamente
  (pass→partial = regressione). Riduzione token valutata ANCHE sugli scenari
  completati con qualità equivalente (nessun premio per interruzione
  anticipata).
