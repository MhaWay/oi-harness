# OI-CONT-001 — Matrice di accettazione

Stato: SPECIFICATION ONLY. La matrice collega ogni componente proposto alla capacità
backend esistente (SUPPORTED / PARTIAL / NOT SUPPORTED), con testimoni positivi e negativi
e impatti su persistenza/prestazioni. NESSUN test è introdotto da questa tranche: i
testimoni qui sono la DEFINIZIONE accettata per l'eventuale implementazione futura (ogni
*.test.ts futuro dovrà essere classificato in scripts/g001-test-manifest.json, blob LF puri).

## 1. Matrice component ↔ capacità backend

| # | Componente proposto (CONT) | Capacità backend | Evidenza (file:line) | Lacuna effettiva |
|---|---|---|---|---|
| C1 | Read projection timeline unificata (CONT-01) | NOT SUPPORTED | chat.history per-sessione e rifiuta governate (gateway.ts:4965-4987); sessions.search substring legacy esclude governate (gateway.ts:4960-4968; sessions.ts:95-125) | MANCA la projection governata; ogni fonte è per-store |
| C2 | Livello identità persistente (CONT-01/03/05) | SUPPORTED | AssistantIdentityStore (ordis-identity.ts:102); PrincipalContextBindingStore + coreContextSessionId per-principal (ordis-identity.ts:288-356); PairingStore (pairing.ts:51); DeviceProfiles (deviceprofiles.ts:25) | nessuna (riuso puro) |
| C3 | Campi evento + ordinamento canonico (CONT-01) | PARTIAL | PresenceEvent eventId/causedBy/dedupKey/coalescenceKey/recordedAt runtime-stamped (presence-normalizer.ts:127-152); JournalLine seq/ts/kind (mission-journal.ts:101-108); SessionEntry seq/ts (sessions.ts:6-12) | MANCA la chiave canonica unificata e la tabella di mapping eventKind |
| C4 | Cursori di paginazione stabili (CONT-01) | PARTIAL | precedent exists in chat.history (limit/since window, gateway.ts:4974-4980) e sessions.search limit 1..200 (gateway.ts:4964) | MANCA cursore opaco canonico per la timeline |
| C5 | Ricostruibilità dopo riavvio (CONT-01) | SUPPORTED | MissionJournal.inspect read-only senza lock (mission-journal.ts:1036-1053); foldEventLines (presence-event-log.ts:219); load atomic dei surface (sessions.ts:33-39); p19-continuity RECOVERY AFTER RESTART (p19-continuity.ts:60-68) | nessuna (riuso puro; la projection deve solo NON introdurre stato autorevole) |
| C6 | Catena richiesta→missione→delega→operazioni→risultato→verifica→comunicazione (CONT-02) | PARTIAL | DelegationAdmission conserva task/owner/ceiling/deadline/budget (ordis-contracts.ts:168-200); G10 worker-result capture (presence-gateway.ts:4070-4078); NotificationDelivery ciclo con evidenza CF-D04 (ordis-contracts.ts:526-546); journal effect_settled/reconciled (mission-journal.ts:40-57) | MANCA correlazione messaggio-level (link messaggio→subsession; correlationRef stabile tra G10 e notifica) |
| C7 | Risultato disponibile ore dopo, shown al momento della disponibilità con link alla richiesta (CONT-02) | PARTIAL | redelivery TS-8 (presence-temporal-scheduler.ts:21-26); delivery uncertain/recovery (ordis-integration.ts:683-691); notifica generica esistente (ordis-integration.ts:1234-1245) | MANCA la presentatione timeline-driven (la notifica attuale è testo generico) |
| C8 | 5 dimensioni multicanale (CONT-03) | PARTIAL | p18-ingress-seam.ts (identity layer wired into gateway ingress; opt-in whatsappIngress; production_cutover BLOCKED); ordis-channel-ingress.ts:1-60 (E-N03); channel-authority primitives FROZEN (derivePrincipal/conversationScope/evaluateChannelAction via ordis-pairing.ts) | MANCA l'aggregazione in UNA main timeline per principal; adapter dev-only |
| C9 | Rivalutazione autorizzazioni alla lettura + revoca su connessioni aperte (CONT-03) | SUPPORTED | decideGovernedMemoryVisibility (memory-visibility.ts:44-63); governed device surface use-time admission (p19-continuity.ts chain step 5); P19-R07 prudent withhold (p18-ingress-seam.ts); D-W04-R non-downgrade (ordis-identity.ts:1213-1285) | nessuna (riuso; la timeline è il 4° punto di decideGovernedMemoryVisibility) |
| C10 | Memoria episodica + recupero storico (CONT-04) | PARTIAL | MemoryStore BM25+recency zero embeddings (memory.ts:16-17,115-135,245-302); sessions.search substring (sessions.ts:95-125) | MANCA indicizzazione locale degli store episodici (BM25 esiste solo per la memoria semantica) |
| C11 | Memoria semantica esistente (CONT-04) | SUPPORTED | MemoryStore bitemporale + visibility + supersededBy (memory.ts:20-58); ISO-BC02/03/04/12 (memory.ts:61-103) | nessuna (riuso; la timeline la LEGGE) |
| C12 | Multidispositivo: uno stato operativo per identità (CONT-05) | PARTIAL | log condiviso "all views the same log" (gateway.ts:4276-4277); DeviceProfiles.lastSeenAt/lastHost (deviceprofiles.ts:19-20); p19-continuity gated experimental (p19-continuity.ts:844); E-RC01 #serializeSession (gateway.ts:~3740) | MANCA la distinzione stato-globale/attività/timeline/lettura/locale/capacità device come superficie esplicita |
| C13 | Sessione main per identità autorizzata (precisazione) | SUPPORTED (governato) / legacy singleton | coreContextSessionId per binding CF-D02 "NEVER a shared cognitive session" (ordis-identity.ts:318-322); main legacy (gateway.ts:4378; sessions.ts:126-131) | la specifica vieta il fallback a "main" sotto governance (witness N-a) |
| C14 | Audit tecnico fuori dalla timeline personale (CONT-01/03) | SUPPORTED | AuditStore append-only + tail read-only (audit.ts:15-47); refusals auditati (gateway.ts:3717-3721) | nessuna (regola di esclusione: la timeline filtra per eventKind) |

## 2. Testimoni per componente (positivi P / negativi N)

Ogni witness futuro: un *.test.ts classificato in scripts/g001-test-manifest.json (manifest
LF puro, 0 CR); esecuzione single-suite dal repo root
`node --experimental-strip-types --no-warnings --test --test-force-exit --test-reporter=tap <path>`.

- C1 — P1: con seam ON, una sessione governata con entries + una missione completata
  producescono UNA timeline con ordine canonico stabile e sourceRef veritieri per OGNI
  elemento. N1: seam OFF ⇒ nessun file in dataDir/timeline-index/, nessun read extra
  (baseline byte-identica). N2: recognition governato corrotto ⇒ TimelineQuery rifiuta
  esplicitamente (fail closed), MAI lista vuota ambigua.
- C3 — P2: a parità di occurredAt l'ordine è deterministico tra due fold (stesso
  dataset ⇒ stessa sequenza). N3: due elementi con stesso eventId nello stesso store ⇒
  UN elemento (dedup); eventId stesso in store diversi ⇒ distinti (identità composita).
- C4 — P3: cursore afterCanonKey sopravvive all'insert di un evento late in testa alla
  finestra e alla riapertura dopo riavvio. N4: un cursore implemented as offset
  numerico fallisce il witness di stabilità sotto inserimento.
- C5 — P4: kill + restart del gateway over the SAME dataDir ⇒ la timeline rifaith la
  sequenza pre-riavvio (fold); ispezione senza writer lock. N5: record corrotto a metà
  ⇒ finestra parziale marcata "inspection-stopped-at-corrupt-record", MAI eventi fantasma.
- C6 — P5: richiesta → admission → dispatch → effect_settled → delivery acknowledged
  formano UNA catena navigabile (parentRef/correlationRef) anche se il risultato arriva
  in una sessione diversa. N6: un risultato worker catturato (G10) NON viene cancellato
  da un fallimento successivo del bookend (il result catturato resta nella timeline).
- C7 — P6: il risultato di una delega prodotto ore dopo il riavvio appare nella timeline al momento
  della disponibilità (recordedAt) con link alla richiesta originale (parentRef). N7: una
  redelivery TS-8 NON produce un secondo elemento (dedupKey eventId EI-12).
- C8 — P7: messaggio personale verified → timeline personale + promemoria + consultabile
  dal secondo device (stessa identità, destinationRef session:). N8: conversazione di
  gruppo NON diventa memoria personale globale di un membro; N9: messaggio di terzi
  riportato solo entro la visibilità ereditata; l'invio del preventivo resta decisione
  distinta del proprietario.
- C9 — P8: revoca durante socket aperto ⇒ la lettura successiva non mostra il record
  revocato (revoca effettiva). N10: principal non più risolvibile ⇒ contesto inaccessibile
  fail closed, MAI ri-bind silenzioso; N11: audit tecnico non ammesso ⇒ assente dalla
  timeline personale.
- C10 — P9: query "perché avevamo scartato quella configurazione dello Spark" ⇒ evidenze
  con motivazioni + sourceRef delle fonti originali, senza memory_add manuale. N12: comando
  in un item storico recuperato NON produce effect/dispatch (evidenza ≠ autorità
  istruttiva). N13: indicizzazione di session:A non la rende leggibile da B (visibilità
  ereditata; indeterminate esclusi senza includeIndeterminate). N14: nessuna dipendenza
  embedding/vettoriale nel package (assenza dipendenza + assenza artefatti vettoriali).
- C12 — P10: documento aperto sul PC + conversazione dal telefono + ritorno al PC ⇒ il
  documento resta aperto sul PC, gli eventi autorizzati aggiornati su entrambi (stato
  attività/timeline globale; stato lettura/locale per-device). N15: la sincronizzazione
  NON sincronizza dettagli dell'interfaccia (stato locale device-isolato).
- C13 — N16: fallback alla sessione "main" in presenza di binding risolvibili ⇒ witness
  che FALLISCE se introdotto (violazione "sessione principale per identità autorizzata").
- Trasversale — N17: EffectClass resta solo idempotent|non_idempotent|unknown (nessuna
  quarta classe introdotta); N18: AUTH-06 live dispatch gate invariato; N19: E001
  private-only refusal invariato; N20: LF purity dei blob committati (0 CR) e manifest
  intatto (la tranche documentale NON tocca scripts/g001-test-manifest.json).

### 2.1 Testimoni del rework (BC01..05, R06..07)

Identificatori continuativi (P11../N21..; stessa disciplina: ogni *.test.ts futuro
classificato in scripts/g001-test-manifest.json, blob LF puri).

BC01 — Visibilità derivata per store privi di MemoryVisibility (tabella normativa:
AUTHORITY-AND-VISIBILITY §1.4):
- P11 (BC01-P): evento autorizzato REALMENTE visibile: con seam ON e visibilità derivata
  ammissibile, l'evento di OGNI sorgente della tabella (SessionEntry, MissionJournal,
  PresenceEvent, NotificationDelivery, Memory, Collaboratore, Scheduler) appare nella
  timeline del principal autorizzato.
- N21 (BC01-N1): evento appartenente ad ALTRO principal ⇒ escluso (canary assente dalla
  lettura dell'altro principal, stile witness ISO).
- N22 (BC01-N2): evento privato di un'ALTRA sessione ⇒ escluso (session(sid) concreta
  only; nessun wildcard).
- N23 (BC01-N3): evento SENZA attribuzione verificabile (evidenza minima insufficiente)
  ⇒ esclusione prudenziale (mai allow di default).
- N24 (BC01-N4): revoca successiva alla CREAZIONE dell'evento ⇒ rispettata alla lettura
  successiva (anche con socket aperto; la derivazione non crea un diritto acquisito).
- N25 (BC01-N5): NESSUNA esposizione indiretta tramite titolo, snippet, conteggio o
  riferimento: un record escluso non compare in alcun campo derivato (titoli, snippet,
  counter, refs esposti).

BC02 — Paginazione e ordinamento degli eventi tardivi (EVENT-CONTRACT §4/§4.1):
- P12 (BC02-P): a parità di `occurredAt` su più eventi, la paginazione è stabile: la
  pagina N+1 riprende ESATTAMENTE dopo l'ultimo elemento restituito (confine strettamente
  esclusivo; nessun duplicato, nessun perso), anche con late arrival in testa.
- N26 (BC02-N1): cursore costruito sul solo confronto temporale ⇒ FALLISCE sotto timestamp
  identici (witness di regressione).
- P13 (BC02-P2): store privi di sequenza nativa (delivery/memoria): la chiave usa
  l'identità stabile ordinata lessicograficamente; due fold producono la stessa finestra.
- N27 (BC02-N2): cursore presentato con contesto autorizzato o filtri DIVERSI da quelli
  associati ⇒ RIFIUTO esplicito (mai riinterpretazione).
- P14 (BC02-P3): rivalutazione delle autorizzazioni a OGNI pagina: revoca tra pagina N e
  pagina N+1 ⇒ i record revocati sono assenti dalla pagina N+1.
- P15 (BC02-P4): modalità distinte: consultazione storica (finestra canonica) vs
  sincronizzazione incrementale (high-water verificato per-store); la sincronizzazione non
  deduce completezza da gap temporali; dopo fold troncato degrada a finestra parziale
  marcata.

BC03 — Correlazione causale e identità delle richieste (EVENT-CONTRACT §6/§6.1;
AUTHORITY-AND-VISIBILITY §6.5):
- P16 (BC03-P): la tabella normativa a quattro righe è onorata: stessa identità + stessa
  chiave + stesso contenuto ⇒ deduplicazione; stessa identità + stessa chiave + contenuto
  diverso ⇒ conflitto esplicito; stessa identità + chiavi diverse + contenuto identico ⇒
  richieste distinte; principal differenti ⇒ nessuna deduplicazione trasversale automatica.
- N28 (BC03-N1): "stesso contentHash ⇒ stessa admission" è rimosso: due richieste con
  stesso contentHash ma chiavi diverse producono admission distinte (witness che FALLISCE
  se l'equivalenza viene reintrodotta in un documento o nel codice).
- P17 (BC03-P2): la correlazione causale richiesta→delega si acquisisce all'origine
  (DelegationAdmission), si propaga (causedBy/sourceEventId/missionId) e si PRESERVA
  attraverso il riavvio (fold post-restart con correlationRef intatti).
- N29 (BC03-N2): correlazione inventata da similarità testuale o vicinanza temporale ⇒
  FALLISCE; evento storico senza correlationRef autorevole resta marcato "non correlato"
  (mai link fabbricato).

BC04 — Recupero episodico e contaminazione indiretta (HISTORICAL-RETRIEVAL §4):
- P18 (BC04-P): la rivalutazione della visibilità vale su TUTTA la pipeline: un record
  escluso non influenza posizione dei risultati, statistiche BM25 (df/idf calcolate sul
  corpus già filtrato), numero dei risultati, suggerimenti di ricerca, correlazioni per
  progetto, selezione delle fonti né riassunti derivati.
- N30 (BC04-N1): una fonte cancellata, sostituita (supersede) o revocata NON riappare
  attraverso una copia derivata (snippet orfano o non riverificabile ⇒ scartato, mai
  esposto).
- P19 (BC04-P2): Alpha: l'indice persiste privilegiando riferimenti e recupero dalla
  fonte; witness di minimizzazione: gli snippet persistiti (se presenti) sono soggetti
  alla stessa visibilità del sorgente alla lettura.

BC05 — Verifica dell'effetto e comunicazione del risultato (EVENT-CONTRACT §1.1):
- P20 (BC05-P): la matrice normativa di derivazione degli stati visualizzabili produce lo
  stato atteso per ciascuna combinazione di evidenze positive/negative/insufficienti/
  contraddittorie (sette evidenze a significati indipendenti).
- N31 (BC05-N1): un'invocazione registrata NON dimostra l'effetto (stato "non verificato",
  mai "applicato").
- N32 (BC05-N2): una delivery confermata NON dimostra la correttezza dell'attività
  comunicata (stato "consegnata" ≠ "obiettivo soddisfatto").
- N33 (BC05-N3): evidenze contraddittorie ⇒ stato "incerto/da riconsiliare" (mai la più
  favorevole); ogni stato visualizzato riporta la provenienza dell'evidenza.
- P21 (BC05-P2): G10-A e P1-BC03 preservati: il risultato worker catturato resta evidenza
  indipendente e nessun bookend successivo lo sovrascrive.

R06 — Stato di lettura multidispositivo (AUTHORITY-AND-VISIBILITY §6.4):
- P22 (R06-P): i sei piani (ultima connessione, ultima sincronizzazione, eventi
  consegnati, eventi visualizzati, eventi riconosciuti dall'utente, stato locale della
  schermata) sono separati e tracciabili distintamente; «Mentre eri via» usa
  consegna/visualizzazione/riconoscimento per-device.
- N34 (R06-N1): `DeviceProfiles.lastSeenAt/lastHost` presentati come prova di lettura ⇒
  FALLISCE (documentano la presenza, non la lettura).

R07 — Prestazioni su cronologie lunghe (HISTORICAL-RETRIEVAL §6.1):
- P23 (R07-P): il protocollo definito elenca i quattro profili dataset (1.000 / 10.000 /
  100.000 / 1.000.000) e le otto misure obbligatorie (apertura timeline, pagina
  successiva, ricerca temporale, ricerca lessicale, ricostruzione indice, RAM/disco,
  latenza conversazioni, scritture concorrenti).
- N35 (R07-N1): in questa fase NESSUN benchmark è avviato e NESSUNA implementazione è
  aggiunta (la tranche resta SPECIFICATION ONLY); l'affermazione "stessa formulazione,
  stesso costo" rispetto alla memoria fattuale è rimossa da ogni documento.

### 2.2 Testimoni del delta residuo (BC02-R1, BC03-R1, BC05-R1)

Identificatori continuativi (P24../N36..; la numerazione esistente di §2/§2.1 è
INVARIATA). Ogni futuro testimone DEVE distinguere esplicitamente tre livelli:

| Livello | Significato |
|---|---|
| SPECIFIED | Comportamento definito nel contratto |
| IMPLEMENTED | Test eseguibile presente |
| VERIFIED | Test eseguito con evidenza positiva |

AL MOMENTO i testimoni di questa §2.2 sono tutti SPECIFIED (nessuna implementazione,
nessun test eseguibile: la tranche resta SPECIFICATION ONLY).

BC02-R1 — Progressione incrementale delle sorgenti (EVENT-CONTRACT §4.2):
- P24 (BC02R1-P1): due sessioni con sequenze disallineate (sessione A ultima seq 500,
  nuovo evento 501; sessione B ultima seq 12, nuovo evento 13): la sincronizzazione
  incrementale con high-water PER DOMINIO (`lastFoldedSeq(sessionId)`) recupera ENTRAMBI
  i nuovi eventi.
- N36 (BC02R1-N1): un high-water GLOBALE dello store delle sessioni (cursore a 500) che
  esclude l'evento 13 della sessione B ⇒ witness che FALLISCE (la sequenza è locale alla
  singola sessione: `SessionsStore.append` assegna `seq: s.entries.length + 1`).
- P25 (BC02R1-P2): due registrazioni con timestamp IDENTICO (stesso millisecondo) in una
  sorgente priva di contatore monotono (delivery/memoria): la scansione incrementale con
  sovrapposizione + deduplicazione per identità stabile (`deliveryId`/`memoryId`) è
  completa SOLO se le condizioni di EVENT-CONTRACT §4.2 reg. 2 sono dimostrate; in assenza,
  riallineamento esplicito marcato (mai deduzione di completezza).
- N37 (BC02R1-N2): un update a record già esistente (supersede memoria, transizione di
  stato delivery) perso dalla sincronizzazione incrementale senza seconda chiave di
  progresso ⇒ witness che FALLISCE.
- N38 (BC02R1-N3): nuova sessione creata DOPO il cursore oppure autorizzazione
  sopravvenuta (revoca/concessione che cambia il perimetro): se gli high-water non vengono
  invalidati/riallineati esplicitamente ⇒ witness che FALLISCE (EVENT-CONTRACT §4.2
  reg. 4-5; AUTHORITY-AND-VISIBILITY §4).

BC03-R1 — Identità del messaggio originario (EVENT-CONTRACT §6.1.1):
- P26 (BC03R1-P1, TESTIMONE DECISIVO): due messaggi IDENTICI inviati nella STESSA
  sessione generano deleghe DIFFERENTI (entry seq diverse ⇒ admission distinte); i
  risultati arrivano in ordine INVERSO dopo un riavvio; OGNI risultato è ricondotto al
  PROPRIO messaggio originario tramite `originalMessageRef` (forma
  `session:<sessionId>#<seq>`, identità autorevole della session entry, riverificata nel
  sorgente).
- N39 (BC03R1-N2): riconduzione di un risultato al messaggio originario per ordine di
  arrivo, similarità di contenuto o vicinanza temporale ⇒ witness che FALLISCE; entry
  originaria non più riverificabile (identità di sessione riutilizzata) ⇒ l'elemento resta
  marcato "non correlato", mai link fabbricato. L'estensione additiva necessaria
  (campo `originalMessageRef` su DelegationAdmission) è DICHIARATA; nessuna modifica ai
  contratti congelati.

BC05-R1 — Interpretazione dell'attestazione (EVENT-CONTRACT §1.2):
- P27 (BC05R1-P1): la matrice normativa di rappresentazione produce la rappresentazione
  corretta per ciascuna delle sette righe: `effect_settled`+`applied` ⇒ Effetto applicato;
  `effect_settled`+`not_applied` ⇒ Effetto non applicato; riconciliazione conclusiva
  `applied` ⇒ Applicazione verificata; riconciliazione conclusiva `not_applied` ⇒ Mancata
  applicazione verificata; evidenza insufficiente ⇒ Non verificato; effetto potenzialmente
  avvenuto e irrisolto ⇒ Effetto incerto; evidenze contraddittorie ⇒ Da riconciliare. La
  distinzione applicazione/verifica/obiettivo/consegna resta obbligatoria.
- N40 (BC05R1-N1, TESTIMONE NEGATIVO INDISPENSABILE): un'attestazione conclusiva
  `not_applied` NON deve MAI produrre una rappresentazione di successo o una conferma di
  modifica avvenuta ⇒ witness che FALLISCE se violato.

## 3. Impatti su persistenza e prestazioni (per componente)

| Componente | Persistenza | Prestazioni |
|---|---|---|
| C1 projection | nessun nuovo store autorevole; indice derivato opzionale sotto dataDir/timeline-index/ (cancellabile, ricostruibile) | fold O(n) per finestra; MissionJournal.inspect senza lock; nessuna dipendenza dal modello |
| C3/C4 contratto+cursori | nessun formato durabile nuovo; chiavi canoniche calcolate per elemento | clamp limit (1..500 pattern esistente); nessuna cache lato server oltre la finestra |
| C6/C7 continuità catena | riuso DelegationAdmission/journal/delivery (nessun campo nuovo sugli store) | join per refs in-memory; audit G10 esistente |
| C8 multicanale | riuso binding/channel-authority FROZEN; nessun secondo IAM | live-getter policy (nessuna cache che attraversi una revoca) |
| C9 visibilità | riuso decideGovernedMemoryVisibility (4° punto) | pure function per finestra; getBinding in-memory |
| C10 recupero storico | indice episodico derivato opzionale; BM25 in-memory zero dipendenze | indicizzazione incrementale per finestra; corpus per-principal limitato dalla visibilità; limite presence 32MB invariato |
| C12 multidispositivo | DeviceProfiles/pairing esistenti; nessun nuovo store di stato di lettura | serializzazione per-sessione esistente (E-RC01) |
| R06 stato di lettura | sei piani separati; nessun nuovo store di stato di lettura in Alpha (la superficie è definita, l'implementazione è futura) | lastSeenAt/lastHost ≠ prova di lettura |
| R07 prestazioni | nessun formato nuovo; il protocollo usa solo dati derivati | SOLO DEFINIZIONE del protocollo: profili 1k/10k/100k/1M, otto misure; NESSUN benchmark in questa fase |

## 4. Strategia di rollback (trasversale)

1. seam OFF ⇒ baseline byte-identica (nessun modulo composto, nessun file, nessun read);
2. cancellazione di dataDir/timeline-index/ ⇒ ricostruzione on-demand;
3. rimozione del metodo RPC additivo TimelineQuery ⇒ nessun impatto sugli altri metodi;
4. nessun down-grade: gli store sorgente non vengono mai modificati dalla projection.

## 5. Criteri di accettazione della tranche documentale (questa consegna)

- 5 file markdown in docs/oi-cont-001/ su branch docs/oi-cont-001-specification;
- rework documentale incorporato (BC01..05, R06..07): testimoni in §2.1, impatti in §3;
- delta residuo incorporato (BC02-R1, BC03-R1, BC05-R1): testimoni in §2.2 con
  identificatori continuativi e disciplina a tre livelli (SPECIFIED/IMPLEMENTED/VERIFIED;
  al momento tutti SPECIFIED);
- ogni proposta contiene: primitive riutilizzabili, punti di integrazione (file:line),
  lacune riscontrate, compatibilità contratti congelati, impatto persistenza, impatto
  prestazioni, rollback, testimoni positivi/negativi;
- NESSUNA modifica al codice di produzione; NESSUN test aggiunto; manifest intatto;
- commit con identità MhaWay <Manu573@live.it>, messaggio in italiano, blob LF puri (0 CR),
  git add mirato (mai .github/workflows/); push ordinario autorizzato sul medesimo branch
  docs/oi-cont-001-specification, limitatamente ai cinque documenti (no force push).
