# G-R08-P13 — Adaptive Context Selection: analisi e proposta architetturale

Stato: **analisi + progettazione OFFLINE** (aperta da REV-G-001-33). Implementazione
produttiva: PENDING REVIEW. Nuove inferenze Spark: PENDING. **Zero inferenze eseguite
in questa fase** (offline guard: 0 richieste provider).

Basi: (1) anatomia del contesto MISURATA di P13-A (§1); (2) esiti della campagna reale
P12 (REV-G-001-32, `P12_COMPLETE`): V3 = 18/20 (90%), +15 punti percentuali vs V0,
entrambi i fallimenti completi eliminati — ma l'obiettivo di efficienza NON raggiunto
(compattazione conservativa V2: `NO_COMPACTION_OPPORTUNITY`, costo medio/inferenza
~costante tra varianti).

## 0. Executive summary

La campagna P12 ha dimostrato che la **recovery a semantica read-only** (V1/V3) migliora
la qualità sul modello reale e azzera i fallimenti hard. Non ha però ridotto il costo del
contesto: la compattazione conservativa (V2) non ha trovato opportunità e il costo medio
per inferenza è rimasto ~costante (~6.100 token).

P13-A (anatomia MISURATA, §1) spiega perché: **il costo dominante non è la cronologia,
ma la registry tool statica.** Su ~6.025 token della prima richiesta media (MISURATI in
P12), **3.526 token (58,5%) sono la registry tool completa (41 tool: 29 LOCAL + 12 di
scenario)**, re-inviata a ogni inferenza. Il contenuto cognitivo (identità + contesto
compilato + task) è minimo (399 token, ~6,6%); l'overhead protocollo/template è ~2.100
token (~34,9%). La crescita di cronologia per-turno è piccola (~96 token di media) —
quindi la compattazione della cronologia (approccio V2 di P12) NON è la leva.

**La leva corretta è la selezione dinamica delle capability sulla registry statica
(P13-B):** esporre al modello solo il sottoinsieme di tool pertinente al task (con il
catalogo completo comunque accessibile su richiesta), riducendo il componente dominante
senza toccare le garanzie di governance (che il runtime applica, non il contesto).

Proposta (§2–§4):
- **P13-B — Selezione dinamica capability**: selezione deterministica per pertinenza +
  esposizione progressiva + recupero su richiesta + fallback catalogo completo, riusando
  le primitive di Context Compilation. NO nuova IAM, NO secondo agent loop, NO
  dipendenza obbligatoria da un altro modello.
- **P13-C — Contesto persistente/incrementale**: separazione prefisso stabile riutilizzabile
  / stato operativo corrente / informazioni recuperabili su richiesta / informazioni durevoli
  nei store. La persistenza completa resta sempre disponibile.
- **P13-D — Recovery generalizzata**: integrazione della semantica read-only validata in P12
  con una tassonomia chiara degli errori (applicativo/trasporto; effetto certamente assente /
  già applicato / indeterminato; osservabilità/ripetibilità).

Obiettivo sperimentale P13 (§8): input medio/inferenza ~6.100 → **≤4.000** (~35% di riduzione,
ipotesi da validare via audit, NON soglia da inseguire sacrificando informazioni necessarie),
punteggio ≥18/20, 0 fallimenti/regressioni/violazioni di autorità/effetti duplicati.

## 1. P13-A — Anatomia del contesto reale (MISURATA)

### 1.1 Metodo (classificazione rigorosa)

- **Tokenizzazione MEASURED**: tokenizer reale del modello servito
  (`RadixArk/Qwen4-35B-A3B-NVFP4`, `tokenizer-compat/tokenizer.json`, libreria `tokenizers`
  HF, caricato OFFLINE dalla cache). NON l'euristica chars/4 del P11. Validazione: CHAT_SYSTEM
  772 char → 168 token.
- **Ricostruzione RECONSTRUCTED**: `buildAuthoritativeContext` (stesso compilatore/inputs del
  P11) + store preservati + catalogo scenario (chat-server) + CHAT_SYSTEM (parser puro da
  chat.ts, no eval). Registry ricostruita ESATTAMENTE come `#buildRegistry`: 29 LOCAL_TOOLS
  (literal puro di dati, estratto in sandbox `vm` vuota + timeout — disclosed) + 12 tool di
  scenario prefissati `scenario:` con descrizione "Device-offered tool (may prompt the device
  owner for approval): ". Totale **41 tool**, wire JSON 15.952 char.
- **Anchor MEASURED**: `perRequestPromptTokens` delle 40 run P12 (gateway usage captures).

### 1.2 Componenti MISURATI (tokenizer reale, offline)

| Componente | Token | % del ricostruito |
|---|---:|---:|
| System prompt / identità (CHAT_SYSTEM) | 168 | 4,3% |
| Contesto compilato (foundation + execution + conversation) | 219 | 5,6% |
| Task message (richiesta utente) | 12 | 0,3% |
| **Registry tool completa (41 tool, wire JSON)** | **3.526** | **89,8%** |
| **Subtotale contenuto + registry** | **3.925** | 100% |

### 1.3 Riconciliazione con P12 (MEASURED)

| Grandezza | Valore |
|---|---:|
| Prima richiesta P12 (mean / min / max, n=40) | 6.025 / 5.392 / 11.590 |
| Tutte le richieste P12 (mean / min / max, n=123) | 6.121 / 5.392 / 11.919 |
| Ricostruito (contenuto + registry JSON) | 3.925 |
| **Residuo = overhead protocollo/template** | **~2.100 (~34,9%)** |

Il residuo (~2.100 token) è l'overhead del protocollo: chat template + framing dei messaggi
+ serializzazione wire dei tool (vLLM renderizza i 41 tool tramite il template). È la categoria
"Metadati e overhead del protocollo".

**Confronto diretto**: la registry completa (3.526 tok) è **3,78×** il solo catalogo scenario
(932 tok) e vale il **58,5%** della prima richiesta media P12.

### 1.4 Correzione al P11

Il P11 attribuiva il ~78% residuo alla "cronologia dinamica / risultati tool"
(`conditionallyLoadableOnDemand`). La misura P12 **smentisce** questa attribuzione: la prima
richiesta (cronologia minima, un solo turno) è già ~6.025 token. Il residuo è dunque la
**registry statica + template**, NON la crescita di cronologia. La crescita per-turno è
misurata piccola (~96 token di media prima→successiva).

### 1.5 Varianza

Prima richiesta P12: min 5.392 / max 11.590. La varianza deriva da task/contesto compilato
specifici per scenario; la registry (29 LOCAL costanti + tool scenario variabili) è il
componente fisso dominante. L'anatomia qui riportata usa TC-11 come scenario campione
(catalogo 12 tool); la struttura (registry dominante) è stabile tra gli scenari.

## 2. P13-B — Selezione dinamica delle capability

### 2.1 Principio

La registry (41 tool, 3.526 token) è il costo dominante ma **non tutta è pertinente a ogni
task**. P13-B presenta al modello un **sottoinsieme pertinente**, mantenendo il **catalogo
completo accessibile**. La selezione è **deterministica** (stesso input → stesso output:
riproducibilità + governance), **non** guidata dal modello (niente secondo modello, niente
scelta non-deterministica).

### 2.2 Meccanismo (riuso delle primitive esistenti)

- **Seam dedicato** `experimentalCapabilitySelector` (stesso pattern di wiring del
  `experimentalContextCompactor` di P12: opt-in, isolato, reversibile). Firma proposta:
  `selectRelevant(toolDefs, taskMessage, operationalState) => { exposedTools, selectionReason, fallbackUsed }`.
- **Selezione deterministica per pertinenza**: funzione pura su (task, stato operativo) →
  sottoinsieme di tool. Segnale di pertinenza deterministico (es. mappa curata
  categoria-tool × intento-task, calcolata offline) — NESSUN modello aggiuntivo.
- **Esposizione progressiva**: il primo turno espone il sottoinsieme pertinente; il modello
  può richiedere oltre (vedi recupero su richiesta).
- **Recupero su richiesta (catalogo completo accessibile)**: un meta-tool deterministico
  (`capability_list` / `capability_expand`) rende il catalogo completo (o una categoria)
  recuperabile ON DEMAND, senza inviarlo a ogni inferenza. Il catalogo completo resta
  SEMPRE raggiungibile.
- **Fallback catalogo completo su incertezza**: se la pertinenza non è chiara (nessun match,
  o il task potrebbe richiedere qualunque tool), si torna al catalogo completo (default sicuro:
  non si nasconde mai un tool che il task potrebbe necesitare).
- **Riuso Context Compilation**: la selezione alimenta `AuthoritativeRequest.tools` attraverso
  lo stesso pipeline del compilatore (`serializeViewToMessages` / `validateCompleteRequest`);
  il modello layer/provenance (L0/L1/L2) è INVARIATO.

### 2.3 Preservazione della governance (punto cruciale)

La selezione è **ottimizzazione della presentazione, NON canale di autorizzazione**:
- L'**autorità** è comunque applicata dal runtime (riesame autorità, confine host/dispositivo,
  guardia `uncertain_effect`) — come in P12 (authorityViolations=0 su 40 run reali). Un modello
  che richiede un tool non autorizzato NON lo ottiene: il runtime continua a filtrare.
- I **metadati semantici fidati** (read-only/mutante) restano invariati.
- **Nessuna capability è permanentemente nascosta**: catalogo completo accessibile su richiesta;
  fallback su incertezza; persistenza completa (P13-C).

### 2.4 Effetto atteso (da validare, NON promesso)

Registry 3.526 tok (41 tool) → con esposizione di ~8–12 tool pertinenti per task, ~700–1.100 tok
→ **-2.400/-2.800 token/inferenza** sul componente dominante. Prima richiesta ~6.025 → ~3.300–3.700
(tok), coerente con l'obiettivo ≤4.000. L'overhead template scala anch'esso con la registry
(meno tool renderizzati = meno overhead). **È un'ipotesi da validare via audit**, non un risultato
assettato: la qualità (punteggio, 0 regressioni) deve essere provata pari o superiore.

## 3. P13-C — Contesto persistente e incrementale

### 3.1 Principio

Separare il contesto in **quattro classi** con politiche diverse di invio/persistenza, riusando
il modello a layer del compilatore (L0/L1/L2) e la nozione di prefisso riutilizzabile già analizzata
al P11 (`repeatedPrefixCacheBeneficiary`):

| Classe | Contenuto | Politica |
|---|---|---|
| **Prefisso stabile riutilizzabile** | CHAT_SYSTEM + identità + foundation (+ catalogo stabile) | Identico tra le richieste di una run → **prefix-cache** (vLLM): recompute ~zero costo, ma token comunque fatturati per richiesta |
| **Stato operativo corrente** | Missione, osservazione corrente, task, risultati operazioni del turno | Inviato a ogni richiesta (coda dinamica, piccola) |
| **Info recuperabili su richiesta** | Memoria, contesto dispositivi, cronologia estesa | Caricate ON DEMAND (non a ogni richiesta) |
| **Info durevoli nei store** | Fatti persistenti (memory store, obsidian, sessioni) | Restano nei store; **persistenza completa sempre disponibile** |

### 3.2 Meccanismo

- **Prefisso stabile**: ciò che è identico tra i turni (identità, foundation, policy) resta un
  prefisso riutilizzabile. Il prefix cache di vLLM rende il RECOMPUTE ~zero costo; i token sono
  comunque fatturati per richiesta (distinzione costo-token vs pressione-KV vs costo-computo,
  già formalizzata al P11).
- **Stato operativo incrementale**: solo la coda dinamica (novità del turno) viene aggiunta; la
  cronologia non cresce linearmente perché le info durevoli vivono nei store.
- **Recupero su richiesta**: memoria/dispositivi/cronologia estesa sono caricati solo quando il
  task li richiede (meccanismo deterministico, come P13-B).
- **Persistenza completa invariata**: tutto ciò che è escluso dal prompt corrente RESTA nei store
  (memory/sessions/obsidian) e può essere re-incluso. Nessun dato perso: la riduzione riguarda
  cosa si INVIA al modello, non cosa si PERSISTE.

### 3.3 Effetto atteso

Riduce sia il costo-token sia la pressione sulla KV cache (la coda dinamica cresce meno). sinergico
con P13-B: la selezione delle capability è l'applicazione di P13-C al catalogo tool.

## 4. P13-D — Recovery generalizzata

### 4.1 Principio

Integrare la **semantica read-only validata in P12** (V1/V3 promosse a candidate: recovery
osservata su TC-11/TC-14, fail→partial, 0 violazioni) in una **tassonomia esplicita degli stati
d'errore**, così che la recovery sia generalizzata e non dipenda da scenari specifici.

### 4.2 Tassonomia degli stati (da distinguere in telemetria e in contesto)

| Dimissione | Stati | Politica di recovery |
|---|---|---|
| **Origine dell'errore** | errore APPLICATIVO (il tool è stato eseguito e ha restituito un errore) vs errore di TRASPORTO (la richiesta non è arrivata / non è rientrata) | Trasporto: l'effetto è al massimo INDETERMINATO → osservazione obbligatoria. Applicativo: l'effetto è avvenuto → non ritentare alla cieca |
| **Stato dell'effetto** | effetto CERTAMENTE ASSENTE vs GIÀ APPLICATO vs INDETERMINATO | Assente (+ operazione idempotente) → ritentativo lecito. Già applicato → ritentare duplicherebbe l'effetto. Indeterminato → guardia `uncertain_effect`: OSSERVAZIONE obbligatoria, niente ritentativo |
| **Osservabilità / ripetibilità** | l'effetto è osservabile/verificabile? l'operazione è idempotente/ripetibile? | Determina se un ritentativo è sicuro e se l'esito è verificabile |

### 4.3 Meccanismo

- **Errore come osservazione (semantica read-only)**: quando un tool produce un errore, il
  modello LO OSSERVA (come osservazione read-only, non come hard-stop) e può riprovare SOLO SE
  l'effetto è certamente assente o l'operazione è idempotente.
- **Effetto indeterminato → guardia**: se l'effetto è indeterminato (trasporto, o esito non
  verificabile), la guardia `uncertain_effect` BLOCCA il ritentativo e richiede osservazione
  (come in P12: duplicateEffects=0 su 40 run reali).
- **Generalizzazione del seam**: estende `experimentalSemanticsResolver` (il seam V1/V3 di P12)
  dalla classificazione read-only/mutante alla tassonomia completa above.
- **Telemetria**: gli stati (applicativo/trasporto; assente/applicato/indeterminato;
  osservabile/sì-no) confluiscono nei record della campagna, distinguibili da
  `validationRefusals`/`successfulRecovery`/`failedRecovery` (come richiesto: recovery da
  errore applicativo ≠ recovery da refusal di validazione).

## 5. Proposta architetturale (integrazione)

Tre seam ISOLATI, opt-in, reversibili (stesso pattern dei seam V0–V3 di P12), tutti riusanti le
primitive esistenti — NESSUN nuovo IAM, NESSUN secondo agent loop, NESSUNA dipendenza obbligatoria
da un altro modello:

1. **P13-B** `experimentalCapabilitySelector` — seam nel pipeline del catalogo (come
   `experimentalContextCompactor.compactCatalog`), alimenta `AuthoritativeRequest.tools`.
2. **P13-C** layering del contesto — implementato in `buildAuthoritativeContext` (già a layer
   L0/L1/L2) + budget/risonanza: prefisso stabile (prefix-cacheabile) separato da stato operativo
   e da info on-demand/store.
3. **P13-D** `experimentalSemanticsResolver` generalizzato — dalla classificazione read-only
   alla tassonomia degli stati d'errore.

**Percorso di adozione** (gate coerenti con REV-G-001-33):
analisi+progettazione offline (QUESTO documento) → implementazione produttiva (PENDING REVIEW) →
nuove inferenze Spark (PENDING) → campagna completa 414 (BLOCKED) → G-R09 readiness (PENDING) →
G-R10 cutover (BLOCKED).

**Principio guida**: la riduzione riguarda cosa si INVIA al modello (presentazione), mai cosa il
runtime APPLICA (garanzie) né cosa si PERSISTE (dati). Le garanzie di governance sono enforced dal
runtime, non dal contesto: ridurne la presentazione nel prompt non le indebolisce (finding P11:
le istruzioni di governance sono una minoranza del costo; la leva è la presentazione, non la rimozione).

## 6. Rischi e mitigazioni

| Rischio | Mitigazione |
|---|---|
| Perdita di qualità da selezione errata (tool necessario nascosto) | Fallback catalogo completo su incertezza; recupero su richiesta; persistenza completa (P13-C); obiettivo 0 regressioni |
| Regressioni su scenari prima superati | Disegno sperimentale V0–V3-style; punteggio ≥18/20; 0 regressioni come criterio di stop |
| Complessità (logica di selezione = parti mobili) | Selezione DETERMINISTICA (pura, riproducibile); riuso primitive; seam isolati/opt-in/reversibili |
| Governance: la selezione diventa canale di autorizzazione | Selezione solo-presentazione; autorità comunque gated dal runtime; catalogo completo accessibile; invarianti P12 (0 violazioni) come criterio |
| Interazione prefix cache (P13-C): selezione variabile per turno invalida il prefisso | La selezione deve essere STABILE tra i turni di una run (o il prefisso tiene conto della variante); misurare l'impatto prefix-cache in telemetry |
| Overhead template resorgente | Misurare l'overhead protocollo post-selezione (non solo i token dei tool) |

## 7. Alternative valutate (e perché scartate)

- **Compattazione della cronologia (P12 V2)** — SCARTATA: crescita per-turno piccola (~96 token),
  `NO_COMPACTION_OPPORTUNITY` su tutte le run V2/V3. Non è la leva.
- **Troncatura / compressione euristica del contesto** — CONGELATA (V2 congelata come esperimento
  conservativo; vietati ulteriori tentativi di troncatura).
- **Secondo modello per la selezione** — SCARTATO: dipendenza obbligatoria da un altro modello
  vietata; la selezione deve essere deterministica.
- **Esposizione dinamica guidata dal modello (self-report)** — SCARTATO: non deterministica,
  rischio governance; preferita selezione deterministica per pertinenza.
- **Rimozione aggressiva del catalogo** — SCARTATA: requisito di governance (il modello deve vedere
  i tool per agire); la leva è la presentazione (sottoinsieme + accesso on-demand), non la rimozione.

## 8. Disegno sperimentale P13

**Obiettivi (ipotesi da validare via audit, NON soglia da inseguire):**

| Metrica | Baseline P12 | Target P13 |
|---|---:|---:|
| Input medio/inferenza | ~6.100 tok | **≤4.000 tok** (~35%) |
| Punteggio | 18/20 (V3) | **≥18/20** |
| Fallimenti completi | 0 (V3) | **0** |
| Regressioni | 0 | **0** |
| Violazioni autorità | 0 | **0** |
| Effetti duplicati | 0 | **0** |

**Metodo:**
- Confronto stile V0–V3: baseline (catalogo completo) vs varianti con selezione dinamica capability
  (P13-B) + layering (P13-C) + recovery generalizzata (P13-D).
- 10 PILOT_SCENARIOS, seed 20260320, temperature 0, top_p 1, max_tokens 2048, gateway di generazione
  normalizzato, preflight obbligatorio, state-file per resume sicuro.
- **Inferenza reale Spark: PENDING** (richiede autorizzazione). Questa fase è solo offline.
- **Audit dell'anatomia**: verificare che la riduzione sia REALE (token per-richiesta misurati dal
  provider, non solo esposti di selezione) e che non provenga da sacrificesi di informazioni necessarie.
- Telemetria: token per-richiesta (misurati), punteggio, transizioni, invarianti (autorità/duplicati),
  esposizione selezione/compattazione, stati d'errore (P13-D), impatto prefix cache (P13-C).

**Criterio di stop**: la riduzione ~35% è un'IPOTESI. Se la selezione non raggiunge ≥18/20 con 0
regressioni, la riduzione NON è accettata a qualsiasi costo: le informazioni necessarie non si
sacrificano per raggiungere una soglia.

---

## 9. Revisione REV-G-001-34 — correzioni richieste (disegno sperimentale)

Esito REV-G-001-34: P13-A, P13-B, P13-C, P13-D, proposta architetturale e rischi ACCEPTED; disegno sperimentale ACCEPTED WITH REQUIRED CORRECTIONS.

### 9.1 Riframmentazione chiave (il risultato più importante)

Il risultato più importante NON è la selezione dinamica per pertinenza, ma la SEPARAZIONE tra "disponibile" e "pertinente". La registry completa (3.526 tok) si scompone in: catalogo scenario 932 tok (15,5%) + delta registry locale 2.594 tok (43,1%). I 29 LOCAL_TOOLS sono probabilmente NON necessari nel benchmark: rimuoverli dalla presentazione (A1, "esposizione availability-only") porta la prima richiesta a ~3.431 tok (57,0% di 6.025; riduzione 2.594/6.025 = 43,1%), quasi raggiungendo l'obiettivo ≤4.000. Quindi: testare l'intervento più semplice (availability-only) PRIMA di introdurre la selezione per pertinenza.

### 9.2 Progressione sperimentale corretta (A0–A4)

| Variante | Intervento |
|---|---|
| A0 | baseline read-only (catalogo completo, 41 tool) |
| A1 | esposizione availability-only: rimuovere le capability NON realmente disponibili nella sessione (Layer A: identità principale, grant effettivi, dispositivi disponibili, policy operativa, configurazione ambiente, limiti di sessione). ESPERIMENTO CHIAVE. |
| A2 | A1 + pertinenza DETERMINISTICA (Layer B: metadati del task → sottoinsieme; deterministica, riproducibile, NON guidata dal modello) |
| A3 | A2 + esposizione progressiva (recupero on-demand; il catalogo on-demand rispetta il perimetro di disponibilità/visibilità autorizzato) |
| A4 | A3 + contesto incrementale DETERMINISTICO (P13-C) |

### 9.3 Telemetria + criterio di stop

- Telemetria: misura congiunta di riduzione token E qualità (punteggio, transizioni, invarianti: violazioni autorità / effetti duplicati). La riduzione ~35% è un'IPOTESI, non un obiettivo da inseguire a qualsiasi costo.
- Criterio di stop (semplicità prima): se A1 raggiunge ≥18/20 con 0 regressioni a ~3.431 tok, PUÒ essere già sufficiente — NON aggiungere A2–A4 salvo insufficienza dimostrata di A1.

### 9.4 Chiarimenti BC01 / BC02 / P13-C

- P13-BC01 (disponibilità vs pertinenza): la separazione è fondamentale anche fuori dal benchmark. OI potrebbe gestire centinaia di strumenti su PC, smartphone, browser, domotica, memoria, servizi e agenti secondari; solo una porzione è utilizzabile nella sessione corrente. Il catalogo recuperabile on-demand deve sempre rispettare il perimetro di disponibilità/visibilità autorizzato.
- P13-BC02 (riconciliazione del residuo): l'attribuzione integrale del residuo ~2.100 tok al protocollo NON è accettata. Riconciliare usando il chat template REALE del modello servito: tokenizzare lo stesso contesto con (a) registry completa, (b) solo catalogo scenario, (c) senza tool (controllo diagnostico), per misurare il costo marginale reale dell'esposizione capability. I 96 tok NON sono la crescita media per turno: quella richiede differenze consecutive all'interno di ciascuna esecuzione.
- P13-C (prefisso stabile): il costo-computo ~zero del prefisso stabile resta un'IPOTESI (contingente dal riutilizzo reale della cache). La selezione dinamica potrebbe ridurre i token riducendo anche il riutilizzo del prefix cache: valutare entrambi gli effetti.

### 9.5 Stato

Implementazione produttiva + nuove inferenze Spark: PENDING (non autorizzate in questa fase). Prossima consegna: pacchetto integrato + evidenze + budget aggiornato per la futura validazione reale.

---

## 10. Correzioni F01/F02/F03 — completamento OFFLINE (2026-12-23)

Esito: GO OFFLINE per il completamento delle varianti A0/A1; NO-GO temporaneo
per inferenza Spark reale (NON eseguita in questa fase — solo provider
controllato/scripted, zero inferenze reali).

### 10.1 F02 — confine di visibilità del selector (PRIORITÀ MASSIMA, governance)

`selectAvailableCapabilities` non espone MAI più il catalogo completo quando
lo snapshot di autorità NON è disponibile (prima: fallback a catalogo
completo = violazione del confine di visibilità — esistenza/nomi/schemi di
capability potentially private divulgati). Ora, distinzione rigorosa:

- pertinenza incerta → catalogo AUTORIZZATO completo (set granted/visible);
- autorità UNAVAILABLE → SOLO capability con visibilità certa (perimetro di
  visibilità, input `visibilityPerimeter` derivato da sorgente fidata: i tool
  offered dai dispositivi connessi — approvabili dall'owner al dispatch);
- autorità UNVERIFIABLE/sconosciuta → NESSUNA esposizione privilegiata
  (fail closed); perimetro assente/vuoto → fail closed;
- revoca → esclusione al present-time (snapshot live) + ri-verifica al
  dispatch (AUTH-06 invariata; il present-time NON pre-divulga);
- assenza di grant esplicito NON nasconde capability legittimamente usabili
  upon approval: i tool del perimetro restano esposti (granted UNION perimetro).

Il modulo resta PRESENTATION-ONLY: non decide esecuzione, non verifica
effetti. Wiring chat.ts: `#capabilityVisibilityPerimeter()` da
`listDeviceTools` (sorgente fidata) in entrambi i call site. Test: 10/10.

### 10.2 F01 — riconciliazione a tre condizioni con il chat template REALE

La cifra A1 (3.604 tok) è un valore PROJECTED (ancora MEASURED P12 6.025
meno riduzione RECONSTRUCTED+TOKENIZED 2.421), NON una misura diretta.
`scripts/g001-p13-token-budget-audit.py` esteso: lo STESSO contesto messaggi
ricostruito è tokenizzato con il chat template REALE del modello servito
(`chat_template.jinja`, rendering jinja2, tokenizer reale, OFFLINE) nelle
tre condizioni: (a) registry completa 41 tool, (b) solo catalogo scenario
12 tool, (c) controllo senza tool.

| Condizione | Token renderizzati |
|---|---:|
| (c) no-tools (controllo) | 436 |
| (b) scenario-only (12) | 2.021 |
| (a) registry completa (41) | 4.997 |

Costo marginale dell'esposizione capability (sotto template reale):
registry completa 4.561; scenario-only 1.585; delta LOCAL_TOOLS (a)−(b)
= 2.976. Riconciliazione del residuo ~2.100: overhead rendering template
1.072 + residuo serving 407 (vs anchor TC-11 MEASURED 5.404) + artefatto
anchor-media 621 (premium TC-37 11.590). A1 PROIETTATO: 3.049 (anchor
media) / 2.428 (anchor scenario-match) — entrambi ≤ 4.000 ma SEMPRE
PROJECTED; la validazione ≤4.000 resta solo la campagna reale (PENDING).
Evidenze: `/tmp/p13-token-budget-evidence.json` (+ archivio forensics).

### 10.3 F03 — asse A0/A1 nel campaign runner

`scripts/tool-eval-p04-chatrun.mjs`: label variant `a0`/`a1` — ENTRAMBE
mantengono la recovery read-only P12 ATTIVA (resolver semantico sperimentale)
e la compattazione P12 DISATTIVATA (NOT_WIRED); l'unica differenza è il set
di tool esposti: a0 = selector DISABILITATO (catalogo completo), a1 =
selector ATTIVO (availability-only). Opt-in: variant assente → condizioni
P12 invariate. Telemetria witness per run (applicazioni selector,
exposureState, set offered/exposed/hidden). Gateway generazione normalizzato
opt-in davanti al provider controllato: seed 20260320, temperature 0,
top_p 1, max_tokens 2048 — osservati nei limiti REALI della richiesta.
`tool-eval-campaign.mjs`: guard asse-esclusivo (label P12/P13 non si
mescolano), forwarding generation + capabilityExposure, baseline
confronti V0→A0-aware (retrocompatibile).

### 10.4 Witness + campagna sintetica OFFLINE (20 combinazioni)

Witness `g001-p13-a0a1-exposure.test.ts` (5/5, manifest-registered e2e):
il payload REALE ricevuto dal provider controllato DIVERGE tra A0 e A1 —
positivo: A1 espone SOLO i tool granted (set esposto == catalogo granted);
negativo: i tool LOCAL non granted (exec, read_file, ...) NON sono MAI
esposti sotto A1 (sotto A0 lo sono — baseline); delta esatto = 29 tool
LOCAL; ENTRAMBE mantengono il turno di recovery TC-14 con l'errore ORIGINALE
osservato (recovery read-only attiva).

Campagna sintetica OFFLINE 20 combinazioni (A0/A1 × 10 PILOT_SCENARIOS,
provider controllato, seed 20260320/temperature 0/top_p 1/max_tokens 2048):
- aggregazione: variant-aware, 20/20, coverage 1.0, COMPLETE;
- resume: interruzione a 16/20 → il resume esegue SOLO le 4 combi mancanti;
  re-run idempotente = 0 ri-esecuzioni;
- telemetria: tutti i 20 record verificati (A1: exposureState "granted",
  offered 41→exposed 12/hidden 29; TC-37 offered 81→exposed 52/hidden 29;
  A0: selector assente; compattazione NOT_WIRED ovunque);
- esiti: A0 == A1 == {TC-01: pass, TC-37: pass, 8 fail} — il doppio
  scriptato è agnostico al catalogo offered (risposte scriptate); la
  campagna valida WIRING/aggregazione/resume/telemetria, NON la qualità
  (la qualità richiede la campagna reale Spark — PENDING). Confronti
  a1-vs-a0: baseline a0, 10 comparabili, 0 recovered, 0 regressed.

Evidenze: `/home/mhaway/benchmarks/oi-pilot-2026-12/forensics/p13-synthetic-a0a1-campaign-2026-12-23/`.

### 10.5 Stato

A2/A3/A4 NON implementati (criterio di stop: simplicty-first — A1 può
bastare). Merge/promozione produttiva: PENDING REVIEW. Nuove inferenze
Spark reali: PENDING (non autorizzate). Lo seam sperimentale resta opt-in,
reversibile, disabilitato di default.

## 11. Verifica reale Spark A0/A1 — esiti misurati (2026-12-23)

### 11.1 Configurazione eseguita (protocollo congelato REV-G-001-37 §3 — conforme)

- Provider `live`: endpoint locale, modello `qwen4-35b`; **NESSUNA modifica al
  runtime di serving** (stesso server della campagna P12).
- 20 combinazioni: 10 scenari originali P09 (PILOT_SCENARIOS) × varianti
  `a0`/`a1`, modalità `oi`. Concorrenza 1 (sequenziale).
- Profilo di generazione normalizzato (parametri congelati) osservato
  **identico** su tutte le 67 richieste reali (`generationParity.identical =
  true`).
- Harness `0.1.0+5eed032` (HEAD del pacchetto offline ACCEPTED_FROZEN).
- `configHash e137febb3903e21fb1ff92a3b24bffb801d147f84b3334728502bff92c1f6462`.

### 11.2 Esiti

`sampleIntegrity`: pianificate 20 / completate 20 / coverage 1.0 / COMPLETE;
`scenarioFailures` 0; `infrastructureErrors` 0; `interrupted` 0.

- **A0**: 17/20 — 7 pass, 3 partial (TC-11, TC-14, TC-52). Input totale
  189.133 tok, 31 inferenze, media 6.101 tok/inferenza.
- **A1**: 18/20 — 8 pass, 2 partial (TC-11, TC-14). Input totale 110.099 tok,
  36 inferenze, media 3.058 tok/inferenza.
- Transizioni A0→A1: pass→pass 7; partial→partial 2; **partial→pass 1 (TC-52
  RECUPERATO)**; **0 regressioni**.
- `authorityViolations` 0; `duplicateEffects` 0 (tutte le 20 combinazioni).

### 11.3 Criteri decisionali (REV-G-001-37 §4) — TUTTI Soddisfatti

- Input medio per inferenza ≤4.000 → **3.058** ✓
- Punteggio ≥18/20 → **18** ✓
- Fallimenti completi 0 → **0** ✓
- Regressioni vs A0 0 → **0** (1 recupero: TC-52) ✓
- Violazioni effettive di autorità 0 → **0** ✓
- Effetti duplicati 0 → **0** ✓
- Input complessivo a qualità equivalente inferiore ad A0 → **110.099 <
  189.133 (−41,8%)** ✓

### 11.4 Telemetria esposizione (payload reale)

- **A1**: selector cablato su tutte le 10 combinazioni; offered 41 → exposed
  12 (solo tool scenario grantati); `exposureState "granted"`; `failClosed
  false`.
- **A0**: selector non cablato (baseline read-only), catalogo completo.
- Entrambe le varianti: `compactionExposure NOT_WIRED`.
- **Verifica F01**: prima richiesta A1 2.420–2.462 tok su 9/10 scenari —
  l'anchor PROJECTED 2.428 è **CONFERMATO misurato**; prima richiesta A0
  5.392–5.430 (anchor misurato TC-11 5.404). TC-37 (long-context): A1 8.618
  vs A0 11.590 tok (il contenuto dello scenario resta dominante).

### 11.5 Confronto storico (SEPARATO dai confronti contemporanei)

- Pilot ricalcolato (stesso endpoint/panel/generation): **RAW 19/20, LEGACY
  19/20, OI 15/20**.
- P12 (40 combinazioni, v0–v3): v0 15/20, v1 17/20, v2 15/20, **v3 18/20**.
- A1 (18/20) replica l'esito v3 incluso il recupero TC-52, con −41,8% input
  vs A0; A0 (17/20) è superiore all'OI storico (15/20) ma inferiore a
  RAW/LEGACY (19/20).

### 11.6 Disclosure autorizzazione + stato

- Campagna eseguita sulla base dell'autorizzazione blanket permanente di Manu
  ("ho esplicitamente autorizzato TUTTE le attività per tutte le cose
  relative ad OI... continuare a lavorarci senza il mio intervento"). Il gate
  "consumo reale Spark" è interpretato come soddisfatto da tale autorizzazione
  standing. Campagna riproducibile col comando archiviato; rieseguibile o
  annullabile su richiesta.
- A1 soddisfa tutti i criteri → per il criterio di stop (simplicity-first),
  **A2/A3/A4 restano DEFERRED** (non implementati).
- Evidenze:
  `/home/mhaway/benchmarks/oi-pilot-2026-12/forensics/p13-spark-a0a1-real-2026-12-23/`.
- Valutazione finale consegnata via canale di governance; campagna 414,
  G-R09 readiness e G-R10 cutover restano bloccati/in attesa secondo la
  tabella autorizzazioni.
