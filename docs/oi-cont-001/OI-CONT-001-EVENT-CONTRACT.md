# OI-CONT-001 — Contratto eventi della timeline personale unificata

Stato: SPECIFICATION ONLY. Il contratto definisce la FORMA LOGICA degli elementi della
read projection (CONT-01) e le garanzie operative: ordinamento deterministico, paginazione
con cursori, gestione eventi in ritardo, deduplicazione, ricostruibilità dopo riavvio.

## 1. Campi logici minimi (e mapping sulle primitive esistenti)

Ogni elemento proiettato (`TimelineItem`) porta i campi logici minimi richiesti. REGOLA:
ogni campo è RIUSATO o DERIVATO da identificatori/campi già esistenti; NESSUNA duplicazione
puramente nominale (se un campo esiste già in una forma autorevole, la projection lo
riferisce, non lo rinomina).

| Campo logico | Significato | Primitive/campi esistenti riutilizzati |
|---|---|---|
| `eventId` | identità stabile dell'elemento | `PresenceEvent.eventId` (presence-normalizer.ts:130, EI-12); per gli altri store: identità composita `<store>:<nativeId>` (es. `journal:<missionId>#<seq>` da `JournalLine.seq`, `session:<sessionId>#<seq>` da `SessionEntry.seq`, `delivery:<deliveryId>` da `NotificationDelivery.deliveryId`) |
| `sourceRef` | riferimento strutturato allo store sorgente autorevole | see sopra; forma canonica `session:<id>#<seq>` / `journal:<missionId>#<seq>` / `presence:<seq>` / `delivery:<deliveryId>` / `memory:<memoryId>` |
| `occurredAt` | istante in cui il fatto È ACCADUTO (autorevole nel sorgente) | `SessionEntry.ts` (sessions.ts:8), `JournalLine.ts` (mission-journal.ts:104), `PresenceEvent.payload`/wake timestamps; MAI rimpiazzato da `recordedAt` |
| `recordedAt` | istante in cui il fatto È STATO REGISTRATO nel log | `PresenceEvent.recordedAt` (presence-normalizer.ts:149, epoch ms assegnato dal log); `EventLogLine.ts` (presence-event-log.ts:134); `JournalLine.ts`; per le sessioni: `SessionEntry.ts` |
| `principalRef` | principal runtime-risolto (mai da parametri client) | `PresenceEventOrigin.principalId` (runtime-stamped, caller cannot forge — presence-normalizer.ts:116); `DelegationAdmission.principalId` (ordis-contracts.ts:174); `PrincipalContextBinding` (ordis-identity.ts:306+) |
| `sessionRef` | sessione di pertinenza | `Session.id` (sessions.ts:15); `coreContextSessionId` del binding (CF-D02); `DelegationAdmission.missionRef.sessionId` |
| `channelRef` | canale/trasporto di origine | `ChannelIdentityBinding` / `deriveConversationScopeKey` (ordis-integration.ts, used by p18-ingress-seam.ts); `PresenceEventOrigin.kind`+`deviceId` (presence-normalizer.ts:112-121) |
| `parentRef` | riferimento gerarchico alla richiesta/missione originale | `PresenceEvent.causedBy` (EI-13, runtime-stamped, causalityDepth capped); `DelegationAdmission.missionId`/`admissionId`/`idempotencyKey` (ordis-contracts.ts:176-183); `JournalLine.missionId`; `NotificationDelivery.sourceEventId`/`missionId` (ordis-contracts.ts:530-534) |
| `correlationRef` | correlazione messaggio-level delega→risultato→notifica (lacuna G10) | `NotificationDelivery.sourceEventId` correlatedTo `sourceEventId|deliveryId` (ordis-contracts.ts:536); `DelegationAdmission.contentHash` (delegationContentHash, ordis-contracts.ts:~200); audit key `ordis.launch.worker_result` con `admissionId`+`missionId` (presence-gateway.ts:4075) |
| `eventKind` | kind normalizzato della timeline | UNIONA i kind esistenti SENZA rinominarli: `JournalKind` (mission-journal.ts:40-57: opened/dispatch_intent/dispatch_settled/effect_settled/quarantined/checkpoint/resumed/closed/budget_committed/reconciled), `PresenceEvent.kind`, `SessionEntry.kind` (note|cmd|result|status|chat), stati `NotificationDelivery` (ordis-contracts.ts:544-546), job fires (scheduler.ts). La normalizzazione è una TABELLA di mapping nella projection, non un nuovo vocabolario autorevole |
| `visibility` | visibilità governata dell'elemento | modello `MemoryVisibility` (memory.ts:61-70: session|personal|project|shared|indeterminate) riusato com'è; decisione via `decideGovernedMemoryVisibility` (memory-visibility.ts:44-63). ABSENT/indeterminate ⇒ mai esposto automaticamente (ISO-BC04) |
| `effectState` | stato dell'effetto | `EffectState` `applied|not_applied` (mission-journal.ts:62) + `EffectClass` `idempotent|non_idempotent|unknown` (mission-journal.ts:60, FROZEN — nessuna quarta classe); `dispatchIsUncertain` (mission-journal.ts:481) per gli stati incerti |
| `verificationState` | stato di verifica | evidenza B-003: `JournalLine` kind `effect_settled`/`reconciled`; invocations.jsonl con `executionId` unikivo (contatore indipendente, il numero di file NON è la prova — disciplina P17-R14/W23); `transportEvidence` della delivery (ordis-contracts.ts:536) |

Regole di mappatura:
- `occurredAt` e `recordedAt` RESTANO DISTINTI: la timeline ordina per `occurredAt` ma
  conserva `recordedAt` per l'audit e per la deduplicazione.
- Un elemento può avere `parentRef` multipli (una missione può avere più dispatch): la
  forma è `readonly parentRef[]` coerente con `PresenceEvent.causedBy` (readonly array).
- NESSUN campo contiene contenuti non autorizzati: i campi sono identificatori e stato;
  il contenuto resta nel sorgente e arriva solo se la visibilità lo ammette.

## 2. Ordinamento deterministico (anche a parità di timestamp)

Ordine totale CANONICO, stabile tra riavvii:
1. `occurredAt` (epoch ms) crescente;
2. a parità: `sourceRank` — rango deterministico dello store sorgente
   (es. presence=1, journal=2, session=3, delivery=4, memory=5 — fissato UNA volta nella
   tabella di mapping, mai ricalcolato per-run);
3. a parità: `seq` nativo dello store (monotonico per costruzione:
   `JournalLine.seq`, `EventLogLine.seq`, `SessionEntry.seq`);
4. a parità residua: `eventId` lessicografico (tie-break finale puro).

DIVIETI: mai ordinare per `Date.now()` di lettura; mai usare l'ordine di fold come ordine
di presentatione se differisce dall'ordine canonico (il fold è per l'ingest, la presentatione
usa la chiave canonica). Questo rende l'ordine riproducibile dopo riavvio e identico su
dispositivi diversi (CONT-05).

## 3. Ricostruibilità dopo riavvio

- La projection NON ha stato autorevole: al boot ricostruisce foldando i sorgenti con le
  funzioni read-only esistenti (`MissionJournal.inspect` mission-journal.ts:1036-1053,
  `foldEventLines` presence-event-log.ts:219, `SessionsStore` load sessions.ts:33-39,
  `NotificationDeliveryStore.load` ordis-integration.ts:670).
- Disciplina writer==fold==inspection (una sola regola di validazione, come
  `validateLine`/`validateEventLine`): un record corrotto TrONCA la fold ai record validi
  e marca l'inconsistenza (come `MissionJournal.inspect`: "inspection-stopped-at-corrupt-record",
  mission-journal.ts:1051-1053) — la timeline degrada a "finestra parziale" con indicazione
  esplicita, MAI fabrica eventi mancanti.
- L'indice derivato (se presente) è verificato contro il fold alla apertura (hash di
  validità); mismatch ⇒ scarto e ricostruzione (mai merge).

## 4. Paginazione con cursori (stabile)

- Cursore OPACO per il client: `{ afterCanonKey, direction, limit }` dove `afterCanonKey`
  è la chiave canonica (§2) dell'ultimo elemento restituito, serializzata come stringa
  deterministica (non un offset numerico).
- STABILITÀ: un cursore residuo resta valido anche se nuovi elementi arrivano IN TESTA
  (late arrival) perché la chiave è (occurredAt, sourceRank, seq, eventId) e la finestra
  è mezza-aperta su `occurredAt <= cursor.occurredAt` (o >= per "più recenti").
- `limit` clampato (pattern esistente: chat.history 1..500 gateway.ts:4976; sessions.search
  1..200 gateway.ts:4964).
- NESSUNA paginazione per offset (fragile sotto inserimenti); NESSUNA cache del risultato
  completo lato server oltre la finestra richiesta.

## 5. Gestione degli eventi arrivati in ritardo (late events)

- Un evento con `occurredAt` precedente al cursore corrente (es. il risultato di una delega che
  arriva ore dopo, riavvio del minion, redelivery TS-8 presence-temporal-scheduler.ts:26)
  è AMMESSO: viene insertato nella posizione canonica, non in coda.
- La notifica di disponibilità (CONT-02) usa `recordedAt` come "momento in cui diventa
  disponibile" e `parentRef`/`correlationRef` per il link alla richiesta originale: la
  timeline mostra l'evento NEL MOMENTO in cui diventa disponibile mantenendo il collegamento
  navigabile alla richiesta (anche dopo riavvio, chiusura browser, altra conversazione,
  cambio dispositivo).
- Redelivery: `dedupKey`/`eventId` EI-12 (presence-normalizer.ts:140-143) garantiscono che
  una redelivery NON crea un nuovo elemento (stessa identità occurrence; la coalescenza
  usa `coalescenceKey`).

## 6. Deduplicazione tramite identità verificabile

- Tre identità, riusate tal quali (nessuna nuova):
  1. **occurrence identity** `eventId` (EI-12): stessa identità a ogni redelivery;
  2. **transmission identity** `dedupKey`: redelivery ≠ nuova azione;
  3. **attention equivalence** `coalescenceKey`: eventi che coalescono condividono la chiave.
- Per le deleghe: `idempotencyKey` + `contentHash` (delegationContentHash,
  ordis-contracts.ts:~198-205): stesso principal + stessa chiave + stesso contenuto ⇒
  stessa admission; contenuto diverso ⇒ REFUSO conflitto di idempotenza (mai due elementi
  per la stessa richiesta-normalizzata).
- Verifica: la deduplicazione della timeline è una funzione PURA su queste chiavi; un
  witness negativo deve provare che due righe con lo stesso `eventId`/`dedupKey` producono
  UN elemento (indipendentemente dal numero di fold/riletture).

## 7. Garanzie obbligatorie (richiamo CONT-01)

- ordinamento deterministico anche a parità di timestamp (§2);
- paginazione stabile tramite cursori (§4);
- gestione degli eventi arrivati in ritardo (§5);
- deduplicazione tramite identità verificabile (§6);
- ricostruibilità dopo riavvio (§3);
- rivalutazione delle autorizzazioni alla lettura (vedi AUTHORITY-AND-VISIBILITY.md §4);
- revoca effettiva anche su connessioni già aperte (ibid. §5);
- nessuna esposizione di contenuti o metadati non autorizzati (visibility §1);
- nessuna dipendenza dalla disponibilità del modello (§3: fold read-only, no provider);
- nessuna modifica degli store sorgente durante la consultazione (ARCHITECTURE.md §8);
- indici e cache derivati, ricostruibili e invalidabili, ammessi se necessari alle
  prestazioni (ARCHITECTURE.md §3.2).

## 8. Impatto su persistenza / prestazioni / rollback (specifica del contratto)

- Persistenza: NESSUN nuovo formato durabile autorevole. L'indice derivato (opzionale)
  contiene SOLO le chiavi canoniche + `sourceRef` + `visibility` (mai contenuti);
  cancellabile e ricostruibile.
- Prestazioni: la chiave canonica è calcolabile per elemento senza I/O aggiuntiva; il
  fold resta O(n) con finestre;BM25 per la ricerca testuale solo on-demand (§ vedi
  HISTORICAL-RETRIEVAL.md), mai all'ingest di ogni evento.
- Rollback: il contratto è puramente descrittivo finché il seam è OFF; con seam OFF non
  esiste `TimelineItem` in memoria né su disco (baseline byte-identica).

## 9. Testimoni (positivi/negativi — sintesi)

-POSITIVO: fold dopo riavvio produce la STESSA sequenza canonica del pre-riavvio (stesso
  dataset ⇒ stesso ordine byte-stabile); evento late con occurredAt vecchio inserito nella
  posizione corretta; redelivery TS-8 non duplica.
-NEGATIVO: due fold con record corrotto a metà ⇒ finestra parziale marcata, MAI eventi
  fantasma; due elementi con stesso `eventId` ma store diversi ⇒ distinti (identità
  composita), stesso `eventId` stesso store ⇒ uno solo; cursore con offset numerico
  (anti-pattern) ⇒ witness che fallisce se regressione introduce offset.
