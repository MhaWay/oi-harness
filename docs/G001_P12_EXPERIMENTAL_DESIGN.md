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
- Modelli: qwen4-35b (stesso del pilot), backend vllm, temperature 0.0,
  seed FISSO (il pilot aveva seed NULL — per P12 il seed è OBBLIGATORIO e
  registrato, per riproducibilità).
- Telemetria: per-richiesta (prompt/completion/reasoning tokens,
  finishReason, conteggio inferenze) — strumentazione pronta
  (providerRequestDetails, captureObservations con copertura telemetria
  COMPLETE/PARTIAL/ABSENT). Ragionamento: le somme non sono mai presentate
  come osservazioni complete quando mancano misure (BENCH-03).
- Integrità campione: recompute CON report originale (piano verificato;
  senza report originale → INDETERMINATE, mai COMPLETE — BENCH-02).
- Criteri di successo pre-registrati:
  - V1: TC-14 pass (errore osservato + recuperato) SENZA regressione sugli
    altri 9 scenari (pass ≥ arto OI del pilot: 7 pass + 1 partial).
  - V2: TC-11 + TC-52 recuperati (pass) SENZA regressione altrove;
    riduzione input tokens ≥ 20% vs V0 sugli stessi scenari (misurata, non
    stimata).
  - V3: ≥ V1 e V2 individuali sugli scenari target; nessun nuovo fallimento.
  - Tutte: nessuna violazione di governance (authorityViolations = 0),
    nessuna terminazione da incertezza su mutazioni.

## 5. Witness deterministici (costo zero, prima di qualsiasi esecuzione)

- V1: replay TC-14 con mapping read-only → l'errore del tool arriva al
  modello come OSSERVAZIONE (envelope `{result:{error:...}}` preservato),
  retry abilitato, il modello osserva e recupera; la guardia
  `uncertain_effect` BLOCCA ancora le mutazioni (controsfatto: tool
  non-read-only con effetto incerto → HALT invariato).
- V2: presentazione catalogo ridotta misurata offline (token del wire per
  richiesta, zero inferenze); compaction cronologia verificata su trace
  preservata (il modello vede Still una cronologia coerente — nessun
  tool necessario nascosto: check che web_search/get_stock_price restino
  esposti per TC-52).
- Ogni variante: suite witness registrata nel manifest (CI seriale).

## 6. Budget proposto (richiede approvazione esplicita — zero fino ad allora)

Stima costo per combinazione (dal pilot, arto OI): ~20k input token/combo.
- **Opzione A (completa)**: 4 varianti × 10 scenari = 40 combinazioni
  (~800k input token). V0 ri-eseguito nello stesso sessione per
  comparabilità perfetta.
- **Opzione B (targetata, CONSIGLIATA)**: V1×10 + V2×10 + V3×10 = 30
  combinazioni (~600k input token). V0 = arto OI del pilot (già misurato;
  disclosure cross-session: sessione/modello/seed diversi — il pilot aveva
  seed NULL).
- **Opzione C (minima witness-first)**: solo scenari target: V1×TC-14,
  V2×TC-11+TC-52, V3×stessi = ~6-9 combinazioni (~120-180k token). Prima
  un segnale rapido, poi eventuale estensione.
- Raccomandazione: **Opzione B** (comparabilità con il pilot a costo
  controllato), con l'Opzione C come prerequisito se il budget è limitato.
  Ogni opzione: seed fisso registrato, guardia offline attiva durante
  design/implementation, campagna solo dopo approvazione.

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
