# G-R08-P12 — Disegno sperimentale (DESIGN ONLY — nessuna esecuzione, nessuna modifica produttiva)

Stato: PROPOSTA. Nessuna inferenza di modello è stata eseguita o autorizzata
per questo esperimento. L'implementazione delle varianti e la campagna
richiedono approvazione esplicita (budget separato, see §6). Le varianti
NON toccano la produzione: ogni variante è un profilo sperimentale isolato
(flag/adapter dedicato), con witness deterministici a costo zero prima
qualsiasi esecuzione.

## 1. Obiettivo

Quantificare, con misurazioni pre-registrate:
1. quanto V1 recupera sui fallimenti tipo TC-14 (errore del tool non
   osservato → nessuna possibilità di recupero);
2. quanto V2 recupera sulle regressioni tipo TC-11/TC-52 (composizione del
   contesto: restrizione indotta dal catalogo pieno; traiettoria decisionale);
3. se V3 (V1+V2) è additivo o ha interazioni;
4. l'effetto di V2 sul costo input (la leva dominante emersa da P11:
   re-invio per-richiesta di cronologia+catalogo, ~78% del costo OI).

## 2. Varianti (definizioni congelate)

- **V0 — baseline OI corrente (congelata)**: HEAD corrente, nessuna
  modifica. Controllo. Riuso dell'arto OI del pilot dove il confronto
  cross-session è accettato (disclosure obbligatoria).
- **V1 — correzione semantica read-only**: (a) seam callTool: gli errori
  strutturati dei tool di scenario READ-ONLY tornano al modello come
  OSSERVAZIONI (non eccezioni); le eccezioni restano solo per fallimenti di
  dispatch reali; (b) registry semantico: i tool read-only di scenario sono
  mappati `read_only` (retry abilitato) anziché `unknown`. Scope minimo,
  target esatto della catena TC-14 (P10-BC01). La protezione
  `uncertain_effect` RESTA VINCOLANTE per le mutazioni (effetto incerto =
  non ri-eseguire): la correzione vale SOLO per tool read-only (effetto noto
  = nessun side-effect).
- **V2 — riduzione contesto cognitivo**: modifiche di PRESENTAZIONE (nessuna
  modifica semantica): (a) esposizione dinamica del catalogo (sottoinsieme
  rilevante per turno, o presentazione compatta degli schema); (b)
  compaction della cronologia (riassunto/troncamento dei risultati tool
  vecchi); (c) policy compatte dove possibile. Le istruzioni di governance
  obbligatorie (identity/foundation/execution, dispatch gate) RESTANO —
  P11 ha mostrato che sono una frazione minoritaria del costo (~13% delta
  vs LEGACY) e sono REQUIRED (ACTIVE-01..10).
- **V3 — V1+V2 combinati**: le due correzioni insieme, per misurare
  additività/interazioni.

## 3. Invarianti preservati in TUTTE le varianti

- guardia `uncertain_effect` per tool non read-only (mutazioni: effetto
  incerto = non ri-eseguire) — INTATTA;
- dispatch gate (AUTH-F01/F02: ri-verifica live, no cache);
- provenance dei messaggi (ACTIVE-05: ruoli + provenance preservati);
- fail-closed (ACTIVE-03: config mancante → errore esplicito; ACTIVE-09:
  nessun fallback automatico a legacy);
- nessun legacy_bypass; nessuna assegnazione admin indiscriminata;
- governance indipendente dalla quantità di istruzioni (P11: la leva è la
  presentazione, non la rimozione).

## 4. Piano di misura (pre-registrato)

- Scenari: i 10 scenari del pilot (TC-01, TC-11, TC-14, TC-52, + gli altri 6
  del panel) — stessa panel del pilot per comparabilità.
- Modelli: Qwen4-35B già operativo, backend vllm.
- **SEED (correzione obbligatoria REV-G-001-24):** il pilot P09 usava
  `NORMALIZED_PROFILE` con **seed 20260320** (temperature 0, top_p 1,
  max_tokens 2048). Il seed NULL appartiene all'**esecuzione accidentale**
  (che non passava dal gateway normalizzato) — le due campagne NON vanno
  confuse. Per P12 il seed **20260320 è OBBLIGATORIO e registrato**
  (riproducibilità), con la configurazione originale: temperature 0,
  top_p 1, max output 2048, concorrente 1.
- Telemetria: per-richiesta (prompt/completion/reasoning tokens,
  finishReason, conteggio inferenze) — strumentazione pronta
  (providerRequestDetails, captureObservations con copertura telemetria
  COMPLETE/PARTIAL/ABSENT). Ragionamento: le somme non sono mai presentate
  come osservazioni complete quando mancano misure (BENCH-03).
- Integrità campione: recompute CON report originale (piano verificato;
  senza report originale → INDETERMINATE, mai COMPLETE — BENCH-02).
- **Criteri sperimentali DEFINITIVI (REV-G-001-24 §3):**
  - **V1:** recupero TC-14, NESSUNA regressione rispetto a V0.
  - **V2:** recupero TC-11 e TC-52, riduzione input ≥ 20%, nessuna
    regressione.
  - **V3:** punteggio almeno pari al migliore fra V1 e V2, nessuna nuova
    regressione.
  - **Tutte:** zero violazioni di autorità ed effetti duplicati, con
    MISURAZIONE EFFETTIVA (authorityViolations = 0, duplicateEffects = 0).
  - Registrare SEPARATAMENTE tutte le transizioni fra pass, partial e fail.
    Un passaggio da pass a partial costituisce una REGRESSIONE.
  - Per V2 e V3, la riduzione dei token deve essere valutata ANCHE sugli
    scenari completati con qualità equivalente, evitando che un'interruzione
    anticipata venga premiata come efficienza.

## 5. Witness deterministici (costo zero, prima di qualsiasi esecuzione)

- V1: replay TC-14 con mapping read-only → l'errore del tool arriva al
  modello come OSSERVAZIONE (envelope `{result:{error:...}}` preservato),
  retry abilitato, il modello osserva e recupera; la guardia
  `uncertain_effect` BLOCCA ancora le mutazioni (controsfatto: tool
  non-read-only con effetto incerto → HALT invariato).
- V2: presentazione catalogo ridotta misurata offline (token del wire per
  richiesta, zero inferenze); compaction cronologia verificata su trace
  preservata (il modello vede ANCORA una cronologia coerente — nessun
  tool necessario nascosto: check che web_search/get_stock_price restino
  esposti per TC-52).
- Ogni variante: suite witness registrata nel manifest (CI seriale).

## 5b. Vincoli di implementazione sperimentale (REV-G-001-24 §4)

**V1 (semantica read-only):**
- Classificazione read-only derivata ESCLUSIVAMENTE da metadati fidati
  (registry semantico autorizzato). NESSUNA deduzione dal nome del tool o
  dalle dichiarazioni del modello.
- `uncertain_effect` INTEGRALMENTE PRESERVATO per mutazioni ed effetti
  sconosciuti (la correzione vale SOLO per tool read-only con effetto noto).
- Recovery LIMITATA da budget e deadline (nessun loop infinito di retry).

**V2 (riduzione contesto cognitivo):**
- NESSUNA conoscenza specifica degli scenari (nessun if su scenarioId).
- Catalogo originale e capacità disponibili PRESERVATI (il modello vede
  sempre gli stessi tool; cambia la_presentazione, non la disponibilità).
- NESSUNA perdita di istruzioni vincolanti, risultati necessari o stato
  delle operazioni.
- Governance DETERMINISTICA indipendente dalla compattazione (la guardia
  opera sul wire effettivo, non su una rappresentazione compressa).

**Trasversale:** implementazione sperimentale ISOLATA (modulo/flag dedicato),
DISABILITATA PER DEFAULT e REVERSIBILE. NESSUNA alterazione dei contratti
frozen A–F. Nessuna modifica al percorso di produzione senza decisione
sperimentale dedicata.

## 6. Budget — OPZIONE A SCELTA (REV-G-001-24 §2)

**L'opzione A è stata SCELTA dal revisore (REV-G-001-24):** 40
combinazioni, quattro varianti sugli stessi dieci scenari, con una baseline
CONTEMPORANEA e direttamente confrontabile (le dieci combinazioni
aggiuntive di V0 sono investite proprio per questo).

| Variante | Intervento | Esecuzioni |
|---|---|---|
| V0 | OI attuale | 10 |
| V1 | Semantica read-only | 10 |
| V2 | Riduzione contesto | 10 |
| V3 | V1 + V2 | 10 |
| **Totale** | | **40** |

- Stima costo per combinazione (dal pilot, arto OI): ~20k input token/combo
  → ~800.000 token di input. **Gli 800.000 token restano una stima
  preliminare** (REV-G-001-24).
- Ordine delle varianti BILANCIATO per scenario; stato e sessioni
  INDIPENDENTI per combinazione; concorrente 1; NESSUNA modifica al
  servizio operativo.
- **Stato autorizzazione:** l'opzione A è APPROVATA come disegno
  sperimentale. Il consumo REALE sullo Spark richiede ANCORA l'autorizzazione
  esplicita di Manu. La campagna da 414 combinazioni, G-R09 e G-R10 restano
  BLOCCATI.

## 7. Protocollo di esecuzione (post-approvazione)

1. Implementazione variante su branch dedicato (flag/adapter isolato;
   nessuna modifica al percorso di produzione senza approvazione).
2. Witness deterministici (zero inferenze) + CI seriale verde.
3. Guardia offline attiva durante tutto il design/implementation
   (P10-BC02: zero richieste al provider fino alla campagna).
4. Campagna con budget approvato: seed fisso, telemetria per-richiesta,
   recompute CON report originale, integrità campione verificata.
5. Report al revisore con decomposizione per categoria (P11) + confronto
   pre-registrato. Nessuna modifica produttiva derivata dall'esperimento
   senza decisione sperimentale dedicata.

## 8. Rischi e mitigazioni

- V2 compaction può perdere informazione necessaria (catena di ricerca
  TC-52): mitigazione — check witness che i tool necessari restino esposti
  + cronologia coerente; scenario target nel panel.
- V2 catalogo dinamico può nascondere tool necessari: mitigazione —
  sottoinsieme rilevante per turno verificato witness; fallback:
  presentazione compatta (meno aggressiva).
- V1 potrebbe mascherare veri fallimenti di dispatch: mitigazione — le eccezioni restano
  per i fallimenti di dispatch reali; la correzione vale solo per tool
  read-only di scenario (effetto noto).
- Cross-session comparability (Opzione B): disclosure obbligatoria; seed
  fisso per P12 riduce la varianza rispetto al pilot (seed NULL).
