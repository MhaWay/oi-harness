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
| `verificationState` | stato di verifica | evidenze INDIPENDENTI (dispatch autorizzato, invocazione registrata, risultato adapter, effect applied, attestazione B-003, delivery confermata, obiettivo soddisfatto); derivazione degli stati visualizzabili: §1.1 |

Regole di mappatura:
- `occurredAt` e `recordedAt` RESTANO DISTINTI: la timeline ordina per `occurredAt` ma
  conserva `recordedAt` per l'audit e per la deduplicazione.
- Un elemento può avere `parentRef` multipli (una missione può avere più dispatch): la
  forma è `readonly parentRef[]` coerente con `PresenceEvent.causedBy` (readonly array).
- NESSUN campo contiene contenuti non autorizzati: i campi sono identificatori e stato;
  il contenuto resta nel sorgente e arriva solo se la visibilità lo ammette.

### 1.1 Evidenze indipendenti e derivazione degli stati di verifica (BC05)

Le evidenze associate a `verificationState` mantengono significati INDIPENDENTI; nessuna
evidenza sostituisce o traduce un'altra:

| Evidenza | Cosa dimostra |
|---|---|
| Dispatch autorizzato | autorizzazione concessa |
| Invocazione registrata | invocazione osservata |
| Risultato adapter | esito dichiarato dall'esecutore |
| Effect applied | applicazione dell'effetto secondo il contratto |
| Attestazione B-003 conclusiva | verifica prevista dal contratto; PUÒ attestare `applied` OPPURE `not_applied` (interpretazione vincolante: §1.2) |
| Delivery confermata | consegna della comunicazione secondo il trasporto |
| Obiettivo soddisfatto | soddisfacimento dei criteri dell'attività |

Regole di non-traduzione (vincolanti):
- un'invocazione registrata NON dimostra l'effetto;
- una consegna riuscita NON dimostra la correttezza dell'attività comunicata;
- il risultato adapter è una DICHIARAZIONE dell'esecutore, non una verifica;
- la nuova timeline PRESERVA rigorosamente quanto consolidato con G10-A e P1-BC03: il
  risultato worker catturato (presence-gateway.ts:4070-4078) resta evidenza indipendente
  e nessun bookend successivo lo sovrascrive o lo degrada.

Matrice normativa di derivazione degli stati visualizzabili:

| Stato visualizzabile | Evidenza positiva | Evidenza negativa | Evidenza insufficiente | Evidenza contraddittoria |
|---|---|---|---|---|
| Autorizzato | dispatch autorizzato presente | rifiuto di autorizzazione (audit) | assenza di ogni evidenza (solo intent) | rifiuto + dispatch successivo non risolto |
| In invocazione | invocazione registrata | — | solo dispatch intent | invocazione con rifiuto preventivo non risolto |
| Effetto applicato | `effect_settled` con `applied` oppure riconciliazione conclusiva `applied` (interpretazione vincolante: §1.2) | `effect_settled` con `not_applied` / riconciliazione conclusiva `not_applied` | invocazione registrata o risultato adapter senza attestazione | `effect_settled` + `reconciled` con esiti opposti |
| Effetto incerto | `dispatchIsUncertain` (mission-journal.ts:481) | — | risultato adapter non attestato | attestazione B-003 + reconciliation contraria |
| Comunicazione consegnata | delivery confermata (CF-D04) | delivery failure marcato | stato `sent` senza acknowledgment | `acknowledged` + esito trasporto contraddittorio |
| Obiettivo soddisfatto | criteri dell'attività verificati (B-003) | rifiuto/fallimento esplicito | sola delivery confermata | obiettivo dichiarato soddisfatto + verifica contraria |

Regola di chiusura: in presenza di evidenze CONTRADDITTORIE lo stato visualizzato è
`incerto/da riconsiliare` (mai la più favorevole); con evidenze INSUFFICIENTI lo stato è
`non verificato` (mai implicito); ogni stato visualizzato riporta la/e evidenza/e da cui
deriva (mai un'etichetta senza provenienza).

### 1.2 Interpretazione dell'attestazione (BC05-R1)

Il journal ammette ENTRAMBI gli stati di esito: anche una riconciliazione conclusiva può
stabilire che l'effetto NON è stato applicato. La presenza di un'attestazione
conclusiva, DA SOLA, NON dimostra l'applicazione dell'effetto. La riga «Effetto
applicato» della matrice §1.1 è corretta solo nella forma seguente
(matrice normativa di rappresentazione, vincolante):

| Evidenza | Rappresentazione |
|---|---|
| `effect_settled` con `applied` | Effetto applicato |
| `effect_settled` con `not_applied` | Effetto non applicato |
| Riconciliazione conclusiva `applied` | Applicazione verificata |
| Riconciliazione conclusiva `not_applied` | Mancata applicazione verificata |
| Evidenza insufficiente | Non verificato |
| Effetto potenzialmente avvenuto e irrisolto | Effetto incerto |
| Evidenze contraddittorie | Da riconciliare |

Regole vincolanti:
- la DISTINZIONE tra APPLICAZIONE (l'effetto è avvenuto), VERIFICA (l'avvenuta
  applicazione è stata constatata), SODDISFACIMENTO DELL'OBIETTIVO (criteri dell'attività)
  e CONSEGNA DELLA COMUNICAZIONE (trasporto) RIMANE OBBLIGATORIA: nessuna riga della
  tabella fonde i quattro piani in un'unica etichetta;
- un'attestazione conclusiva `not_applied` NON deve MAI produrre una rappresentazione di
  successo o una conferma di modifica avvenuta (testimone negativo indispensabile,
  ACCEPTANCE-MATRIX §2.2);
- «Effetto applicato» deriva ESCLUSIVAMENTE da `effect_settled` con `applied` o da
  riconciliazione conclusiva `applied`; mai da un'attestazione conclusiva letta senza
  il suo stato.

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

## 4. Paginazione con cursori (stabile, lessicografica sulla chiave completa)

- Cursore OPACO per il client: `{ afterCanonKey, direction, limit, mode }` dove
  `afterCanonKey` è la chiave canonica (§2) dell'ULTIMO elemento restituito, serializzata
  come stringa deterministica dell'INTERA chiave (occurredAt, sourceRank, seq, eventId) —
  non un offset numerico e non il solo timestamp.
- CONFRONTO LESSICOGRAFICO SULLA CHIAVE INTERA: la finestra successiva è determinata da
  confronto lessicografico sull'intera chiave canonica (`afterCanonKey < item.canonKey`
  per la direzione "successivi"), MAI dal solo `occurredAt`: più eventi possono condividere
  lo stesso timestamp e il solo confronto temporale NON garantisce paginazione stabile.
- CONFINE STRETTAMENTE ESCLUSIVO: l'ultimo elemento restituito è ESCLUSO dalla
  finestra successiva — nessun elemento duplicato né perso tra due pagine.
- STORE PRIVI DI SEQUENZA NATIVA: se uno store sorgente non possiede un `seq` monotonico
  (es. delivery ledger, memoria), la chiave usa l'identità stabile dello store
  (`sourceRef`/`eventId`, ordinamento lessicografico) al posto del `seq`. La regola è
  fissata UNA volta nella tabella di mapping e NON dipende dal numero di righe lette né
  dall'ordine di fold.
- CURSORE VALIDATO E LEGATO AL CONTESTO: il cursore è associato (in modo integro e
  verificabile) al contesto autorizzato della richiesta (principal runtime-risolto) e ai
  filtri della richiesta (sessionRef, eventKind, finestra temporale). Un cursore presentato
  con contesto o filtri DIVERSI da quelli associati viene RIFIUTATO (mai riinterpretato,
  mai rigenerato silenziosamente).
- RIVALUTAZIONE DELLE AUTORIZZAZIONI A OGNI PAGINA: ogni richiesta di pagina rivaluta le
  autorizzazioni (AUTHORITY-AND-VISIBILITY §3): una revoca intervenuta tra due pagine
  esclude i record revocati dalla pagina successiva, anche se il cursore è residuo.
- `limit` clampato (pattern esistente: chat.history 1..500 gateway.ts:4976; sessions.search
  1..200 gateway.ts:4964).
- NESSUNA paginazione per offset (fragile sotto inserimenti); NESSUNA cache del risultato
  completo lato server oltre la finestra richiesta.

### 4.1 Due modalità di consultazione distinte

| Modalità | Scopo |
|---|---|
| Consultazione storica | scorrimento coerente della cronologia |
| Sincronizzazione incrementale | recupero degli eventi divenuti disponibili successivamente |

- CONSULTAZIONE STORICA: finestra canonica stabile (§2/§4 sopra) — un late arrival in testa
  alla cronologia NON sposta la finestra né ripete elementi già restituiti.
- SINCRONIZZAZIONE INCREMENTALE: si basa su una PROGRESSIONE VERIFICABILE DELLE SORGENTI
  definita per DOMINIO DI SEQUENZA INDIPENDENTE (§4.2), mai su un high-water globale dello
  store delle sessioni né su un solo timestamp; il client recupera solo gli elementi con
  progresso superiore all'high-water già confermato per dominio; MAI un gap temporale
  implicito come prova di completezza. Dopo un riavvio con fold troncato
  (inspection-stopped-at-corrupt-record, mission-journal.ts:1051-1053) la sincronizzazione
  degrada a finestra parziale marcata, mai a deduzione di completezza.
- Le due modalità NON si mischiano nello stesso cursore: `mode` è esplicito nel cursore e
  cambia la semantica del confronto (chiave canonica vs high-water di disponibilità per
  dominio).

### 4.2 Progressione incrementale per dominio di sequenza (BC02-R1)

FATTO VERIFICATO SUL CODICE: `SessionsStore.append` assegna la sequenza con
`seq: s.entries.length + 1` (sessions.ts) — la sequenza è LOCALE ALLA SINGOLA SESSIONE,
non globale allo store. Un high-water GLOBALE dello store delle sessioni PERDEREBBE eventi:
sessione A ultima sequenza 500, nuovo evento 501; sessione B ultima sequenza 12, nuovo
evento 13; un cursore globale a 500 escluderebbe erroneamente il nuovo evento della
sessione B. Analogamente un semplice timestamp NON garantisce progressione stretta quando
due registrazioni avvengono nello stesso millisecondo.

DOMINI DI PROGRESSIONE (ogni dominio progredisce indipendentemente):

| Dominio | Contatore monotono | High-water |
|---|---|---|
| Sessioni | `SessionEntry.seq` PER SESSIONE | per `sessionId`: `lastFoldedSeq(sessionId)`; un cursore globale tra sessioni è VIETATO |
| Journal missioni | `JournalLine.seq` per missione | per `missionId`: `lastFoldedSeq(missionId)` |
| Presence event log | `EventLogLine.seq` globale (log append-only unico) | high-water globale del log (dominio realmente globale) |
| Delivery ledger | NESSUN contatore monotono | `recordedAt` + identità stabile `deliveryId`; progressione debole: vedi regola sovrapposizione |
| Memoria | NESSUN contatore monotono | `recordedAt` + identità stabile `memoryId`; progressione debole: vedi regola sovrapposizione |

REGOLE VINCOLANTI:
1. PROGRESSIONE PER DOMINIO: l'high-water è una tupla `(dominio, idDominio, seq/recordedAt)`;
   la sincronizzazione recupera `progresso > high-water` PER OGNI dominio independentemente.
   L'high-water di un dominio NON filtra mai gli eventi di un altro dominio.
2. SORGENTI PRIVE DI CONTATORE MONOTONO (delivery, memoria): la progressione si basa su
   `recordedAt` + identità stabile. Poiché timestamp identici non garantiscono progressione
   stretta, è AMMISSIBILE una scansione incrementale con SOVRAPPOSIZIONE (overlap window
   ≥ un intervallo finito Δ, riconfermata a ogni ciclo) e DEDUPLICAZIONE per identità
   stabile (`deliveryId`/`memoryId` + `eventId` EI-12). La completezza è DEMONSTRATA solo se
   valgono le condizioni previste: (a) ogni record nuovo porta `recordedAt` non decrescente
   rispetto al fold già confermato nel dominio, (b) la sovrapposizione copre l'intervallo
   di jitter osservato tra `recordedAt` e ordine di fold, (c) la deduplicazione per identità
   rende idempotente la ri-scansione. In ASSENZA di una progressione affidabile (condizioni
   non dimostrate) la sincronizzazione NON deduce completezza: esegue un RIALLINEAMENTO
   ESPPLICITO (full rescan marcato del dominio, finestra parziale finché non completo).
3. AGGIORNAMENTI A RECORD GIÀ ESISTENTI (supersede memoria, transizioni di stato delivery,
   reazioni tardive su entry esistenti): un update NON aumenta necessariamente `seq`/
   `recordedAt` del dominio sorgente. La sincronizzazione incrementale NON può rilevare
   gli update solo con l'high-water: per i domini con record mutabili è richiesta una
   seconda chiave di progresso (versione/`supersededBy`/stato) OPPURE il riallineamento
   esplicito del dominio. Un update perso è un DEFECT: il witness negativo lo verifica.
4. RECUPERO DOPO TRONCAMENTO, RICOSTRUZIONE E RIAVVIO: gli high-water NON sopravvivono come
   prova di completezza attraverso un riavvio con fold troncato o ricostruzione dell'indice:
   al boot gli high-water sono SCARTATI e il dominio riparte da un full rescan marcato
   (finestra parziale) finché il fold non è completo e verificato; mai dedurre completezza
   dal solo high-water persistito.
5. INVALIDAZIONE/RIALLINEAMENTO AL CAMBIO DEL PERIMETRO AUTORIZZATO: una revoca o una
   nuova concessione che cambia il perimetro autorizzato invalida gli high-water dei
   domini coinvolti: la sincronizzazione successiva esegue un riallineamento esplicito del
   perimetro (i record precedentemente esclusi possono diventare visibili e viceversa; un
   high-water valido sotto il vecchio perimetro NON è una prova di completezza sotto il
   nuovo). La rivalutazione per pagina (§4) resta valida per la consultazione storica.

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
  ordis-contracts.ts:~198-205): la deduplicazione segue la REGOLA NORMATIVA vincolante
  qui sotto (nessuna equivalenza fuori tabella).
- REGOLA NORMATIVA DI DEDUPLICAZIONE (tabella vincolante):

| Situazione | Comportamento |
|---|---|
| Stessa identità, stessa chiave, stesso contenuto | Deduplicazione |
| Stessa identità, stessa chiave, contenuto diverso | Conflitto esplicito |
| Stessa identità, chiavi diverse, contenuto identico | Richieste distinte |
| Principal differenti | Nessuna deduplicazione trasversale automatica |

- L'identità rilevante è quella RUNTIME dell'ammissione (principal, chiave, contenuto):
  `contentHash` da solo NON identifica una richiesta e NON produce equivalenze di
  ammissione; due richieste con lo stesso contenuto ma chiavi diverse restano distinte.
  L'affermazione "stesso contentHash ⇒ stessa admission" è RIMOSSA da ogni documento della
  tranche (vedi anche AUTHORITY-AND-VISIBILITY §6.5).
- Verifica: la deduplicazione della timeline è una funzione PURA su queste chiavi; un
  witness negativo deve provare che due righe con lo stesso `eventId`/`dedupKey` producono
  UN elemento (indipendentemente dal numero di fold/riletture) e che le quattro righe della
  tabella si comportano esattamente come indicato.

### 6.1 Correlazione causale: acquisizione all'origine, propagazione, preservazione

- `correlationRef` viene ACQUISITO ALL'ORIGINE: al momento dell'ammissione della delega
  (DelegationAdmission) la correlazione richiesta→delega è fissata nei campi autorevoli
  (admissionId/missionId/idempotencyKey) e PROPAGATA lungo la catena con i refs esistenti
  (`PresenceEvent.causedBy` EI-13; `NotificationDelivery.sourceEventId`;
  `JournalLine.missionId`; audit `ordis.launch.worker_result` con admissionId+missionId,
  presence-gateway.ts:4070-4078).
- PRESERVAZIONE ATTRAVERSO IL RIAVVIO: la correlazione vive negli store sorgenti
  (autorevoli) e quindi sopravvive a riavvii, chiusura browser, cambio dispositivo e altra
  conversazione; la projection la LEGGE, mai la ricalcola.
- SE LA CORRELAZIONE NON ESISTE nei dati storici, l'evento RESTA PRIVO DI COLLEGAMENTO
  CERTO: è VIETATO inventarlo attraverso similarità testuale, vicinanza temporale o
  qualsiasi euristica. Un elemento senza correlationRef verificabile è esposto come
  elemento isolato, marcato "non correlato".
- Witness: due eventi dello stesso principal con contenuto simile ma SENZA correlationRef
  autorevole NON devono essere presentati come causalmente collegati; un correlationRef
  derivato da similarità testuale o vicinanza temporale fa FALLIRE il witness.

#### 6.1.1 `originalMessageRef` — identità del messaggio originario (BC03-R1)

I riferimenti di §6.1 (admissionId, missionId, idempotencyKey, sourceEventId) ricostruiscono
la catena OPERATIVA (richiesta→delega→missione→risultato→notifica) ma NON definiscono con
certezza il collegamento con lo SPECIFICO MESSAGGIO dell'utente che ha originato la delega.
La specifica DEFINISCE quindi il riferimento logico:

- **Definizione**: `originalMessageRef` è il riferimento logico al messaggio utente che ha
  originato la delega. FORMA DEFINITIVA (riuso dell'identità autorevole della session
  entry, nessuna duplicazione nominale): `session:<sessionId>#<seq>` — la stessa identità
  composita già canonica per `sourceRef` (§1), derivata da `SessionEntry.seq`
  (sessions.ts:6-12). Il messaggio originario DI UNA DELEGA è la session entry che l'ha
  innescata; la sua identità autorevole È quella della entry, non una nuova stringa.
- **RIUTILIZZO DEGLI IDENTIFICATORI DI SESSIONE**: la forma `session:<sessionId>#<seq>`
  DEVE considerare l'eventuale riutilizzo degli identificatori di sessione (una sessione
  rimossa e ricreata con lo stesso id, ids legacy riciclati): `seq` è monotono DENTRO la
  sessione ma la coppia (sessionId, seq) NON è globalmente unica se gli identificatori di
  sessione vengono riutilizzati. REGOLA: `originalMessageRef` è valido come collegamento
  CERTO solo se la entry esiste ancora nel sorgente e la sua identità non è stata riciclata
  (verifica di esistenza al fold/lettura, come per gli hit dell'indice: riverificazione
  contro il sorgente). Se l'identità della entry non è più riverificabile, il collegamento
  degrada a "non correlato" (mai link fabbricato).
- **ACQUISIZIONE ALL'ORIGINE dal runtime**: il riferimento è fissato DAL RUNTIME al
  momento dell'ammissione della delega (stesso punto di §6.1: DelegationAdmission) e
  PROPAGATO lungo la catena operativa con i refs esistenti (causedBy/sourceEventId/
  missionId) e PRESERVATO attraverso il riavvio (vive negli store sorgenti autorevoli).
- **ESTENSIONE ADDITIVA NECESSARIA (dichiarazione esplicita)**: le primitive esistenti NON
  contengono un campo che colleghi una `DelegationAdmission` alla specifica session entry
  originaria (ordis-contracts.ts:168-205: missionId/admissionId/idempotencyKey/contentHash;
  `NotificationDelivery.sourceEventId` correla delivery→evento ma non il messaggio utente
  originario). La tranche NON modifica i contratti congelati: la specifica DICHIARA
  ESPPLICITAMENTE la necessità di un'estensione additiva futura (campo `originalMessageRef`
  opzionale su DelegationAdmission o record adiacente, forma `session:<sessionId>#<seq>`,
  acquisito all'ammissione dal runtime). FINO A QUELLA ESTENSIONE, il collegamento messaggio
  originario→delega è CERTO solo quando la entry originaria è riverificabile nel sorgente;
  in assenza, l'elemento resta marcato "non correlato" (vietata l'inferenza).
- **Testimone DECISIVO (BC03-R1)**: due messaggi IDENTICI inviati nella STESSA sessione
  generano deleghe DIFFERENTI (identità diverse: entry seq diverse ⇒ admission distinte,
  tabella §6 riga 3); i risultati arrivano in ordine INVERSO dopo un riavvio; OGNI
  risultato deve essere ricondotto al PROPRIO messaggio originario tramite
  `originalMessageRef` (mai per ordine di arrivo, mai per similarità di contenuto). Un
  risultato ricondotto al messaggio sbagliato fa FALLIRE il witness.

## 7. Garanzie obbligatorie (richiamo CONT-01)

- ordinamento deterministico anche a parità di timestamp (§2);
- paginazione stabile tramite cursori: confronto lessicografico sulla chiave completa, confine strettamente esclusivo, rivalutazione per pagina (§4);
- modalità di consultazione distinte (storica vs sincronizzazione incrementale ad high-water
  verificato PER DOMINIO DI SEQUENZA INDIPENDENTE, §4.1/§4.2);
- gestione degli eventi arrivati in ritardo (§5);
- deduplicazione tramite identità verificabile con regola normativa a quattro righe (§6);
- correlazione causale acquisita all'origine, propagata e preservata attraverso il riavvio;
  mai inventata da similarità o vicinanza temporale (§6.1); identità del messaggio
  originario `originalMessageRef` definita con forma logica e estensione additiva futura
  dichiarata (§6.1.1);
- evidenze di verifica a significati indipendenti e stati visualizzabili derivati per matrice
  normativa (§1.1); interpretazione dell'attestazione conclusiva vincolante: un'attestazione
  conclusiva NON dimostra da sola l'applicazione dell'effetto (§1.2);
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
- Rework BC02 —POSITIVO: a parità di `occurredAt` su più eventi, la pagina N+1 riprende
  esattamente dopo l'ultimo elemento restituito (nessun duplice, nessun perso) e la
  sincronizzazione incrementale recupera solo eventi con high-water verificato.
- Rework BC02 —NEGATIVO: un cursore costruito sul solo timestamp salta o ripete elementi a
  timestamp identici ⇒ witness che FALLISCE.
- Rework BC03 —POSITIVO: le quattro righe della tabella §6 si comportano come normative
  (dedup / conflitto esplicito / richieste distinte / nessuna dedup trasversale).
- Rework BC03 —NEGATIVO: correlazione inventata da similarità testuale o vicinanza
  temporale ⇒ witness che FALLISCE; evento storico senza correlationRef resta non
  correlato (mai link fabbricato).
- Rework BC05 —NEGATIVO: invocazione registrata presentata come effetto applicato, oppure
  delivery confermata presentata come obiettivo soddisfatto ⇒ witness che FALLISCE; stato
  visualizzato senza evidenza di provenienza ⇒ witness che FALLISCE.
- Delta R1 (BC02-R1) —POSITIVO: due sessioni con sequenze disallineate (A=500→501,
  B=12→13) recuperano ENTRAMBI i nuovi eventi con high-water per dominio; nuova sessione
  creata dopo il cursore è inclusa; timestamp identici gestiti con sovrapposizione +
  deduplicazione (completezza dimostrata) o riallineamento esplicito.
  —NEGATIVO: high-water globale tra sessioni che esclude l'evento 13 della sessione B ⇒
  witness che FALLISCE; update a record già esistente perso senza seconda chiave di
  progresso ⇒ witness che FALLISCE; cambio di perimetro autorizzato senza riallineamento
  ⇒ witness che FALLISCE.
- Delta R1 (BC03-R1) —DECISIVO: due messaggi identici nella stessa sessione ⇒ deleghe
  differenti; risultati in ordine inverso dopo riavvio ⇒ ogni risultato ricondotto al
  PROPRIO messaggio originario via `originalMessageRef`; riconduzione per ordine di arrivo
  o similarità ⇒ witness che FALLISCE.
- Delta R1 (BC05-R1) —NEGATIVO INDISPENSABILE: un'attestazione conclusiva `not_applied`
  presentata come successo o come conferma di modifica avvenuta ⇒ witness che FALLISCE;
  la matrice §1.2 produce la rappresentazione corretta per ciascuna delle sette righe.
