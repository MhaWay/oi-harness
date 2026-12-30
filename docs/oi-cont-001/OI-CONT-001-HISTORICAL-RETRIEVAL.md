# OI-CONT-001 — Memoria episodica e recupero storico (CONT-04)

Stato: SPECIFICATION ONLY. CONT-04 si concentra sulla memoria EPISODICA e sulla sua
integrazione con la memoria SEMANTICA esistente. NON prescrive embedding: la ricerca
vettoriale sarà valutata solo su risultati misurabili (ALPHA2-K01 rinviato).

## 1. Le quattro categorie e il mapping sugli store esistenti

| Categoria | Definizione | Store/primitiva esistente | Stato |
|---|---|---|---|
| Operativa | informazioni necessarie all'attività corrente | contesto attivo della conversazione (chat.ts context compilation; shadow.ts snapshot BC11) | SUPPORTED (esistente, invariato) |
| Episodica | conversazioni, eventi ed esperienze passate | `SessionsStore.entries` (sessions.ts:6-24), `PresenceEventLog` (presence-event-log.ts), `MissionJournal` (mission-journal.ts), `NotificationDelivery` (ordis-contracts.ts:526) | PARTIAL: i dati esistono ma MANCA l'indicizzazione per il recupero (sessions.search è substring legacy e esclude le governate, gateway.ts:4960-4968) |
| Semantica | fatti, preferenze, conoscenze consolidate | `MemoryStore` (memory.ts:138) — bitemporale, visibilità governata, BM25+recency+importance+exact-phrase (memory.ts:245-302) | SUPPORTED (riusato com'è; la timeline lo LEGGE, non lo sostituisce) |
| Procedurale | procedure e metodi operativi autorizzati | policy P17 (P17AdminPolicyStore CAS), grant store (GrantsStore, presence-gateway.ts:228-231), job scheduler (scheduler.ts:13-27) | SUPPORTED per le procedure AUTORIZZATE; la timeline le presenta, non le crea |

Regola di integrazione: la memoria episodica NON diventa un secondo store di memoria; è
il recupero indicizzato degli store episodici esistenti, compilato NEL contesto con la
stessa disciplina di visibilità della semantica.

## 2. Strategia di recupero (in ordine di priorità, tutti componenti esistenti o puri)

1. **Ricerca lessicale BM25** — riusa la funzione BM25 già presente in memory.ts:116-135
   (k1=1.2, b=0.75, zero dipendenze, deterministica) estesa come indice locale sugli store
   episodici. STESSA formulazione del punteggio, MA NON STESSO COSTO: la dimensione di una
   cronologia episodica può essere molto superiore a quella di una memoria fattuale
   (vedi protocollo di misurazione §6.1, profili fino a 1.000.000 di eventi). Nessun
   modello, nessuna dipendenza: il costo cresce con la dimensione del corpus e va
   MISURATO, non assunto.
2. **Riferimenti strutturati** — correlationRef/parentRef/sourceRef (EVENT-CONTRACT §1) e
   `originalMessageRef` per il messaggio utente originario della delega (EVENT-CONTRACT
   §6.1.1): "recupero delle decisioni precedenti" = follow dei refs (richiesta → admission →
   mission → effect_settled → delivery) senza ricerca testuale; il follow si arresta dove il
   riferimento non è riverificabile nel sorgente (mai link fabbricato).
3. **Recupero temporale** — finestre su `occurredAt`/`recordedAt` con i cursori canonici
   (EVENT-CONTRACT §2/§4); recency come signal (riusare la curva half-life 30 giorni
   esistente, memory.ts:133 RECENCY_HALF_LIFE_MS = 30*24*3600_000, come signal di ranking,
   non come filtro).
4. **Correlazione per progetto e attività** — join su `missionId`/`sessionId`/
   `conversationScopeKey` (già presenti negli store); le attività correlabili sono quelle
   della timeline del principal (visibilità ereditata).
5. **Ricerca semantica opzionale** — FUSIONE sulla stessa interfaccia di score di memory.ts:16-17
   ("embeddings can plug into the same interface later (score is a weighted sum)"): un
   eventuale futuro segnale vettoriale si aggancia lì senza fork. NON introduce embeddings
   in Alpha 1: la valutazione avverrà su risultati misurabili (DGX Spark aarch64: prima
   BM25, riferimenti strutturati, recency e indicizzazione locale).
6. **Selezione delle evidenze pertinenti** — le hit BM25+signals (memory.ts:301-302:
   0.55 lexical + 0.2 recency + 0.15 importance + 0.1 exact-phrase) sono ordinate e le
   migliori N entrano nel budget contestuale.
7. **Compilazione entro il budget contestuale governato** — la compilazione nel contesto
   attivo usa la stessa disciplina dei budget esistenti (MissionBudgets,
   mission-journal.ts:64-69; token accounting chat.ts/core/token-accounting.ts); il
   recupero NON espande il budget: seleziona.

## 3. Vincolo fondamentale: evidenza contestuale ≠ autorità istruttiva

- Un'informazione recuperata dal passato costituisce **evidenza contestuale**, NON acquisisce
  automaticamente autorità istruttiva.
- Meccanismo (tutto esistente, nessuna nuova autorizzazione):
  1. il contenuto recuperato entra nel contesto come blocco MARCATO (provenance: il
     `sourceRef` + `provenance` del record, memory.ts:35-37 "Source of truth, e.g.
     agent:main, user, session:main#12");
  2. l'AUTORITÀ di eseguire resta quella CORRENTE: GrantsStore/P17/ceiling dell'admission
     (A_launch = A_admission ∩ A_current, SHRINK ONLY — p19-continuity.ts); un vecchio
     messaggio contenente un comando NON può essere interpretato come una nuova
     autorizzazione a eseguirlo;
  3. la classificazione degli effetti del turn (execution-adapter.ts classifyOutcome,
     P1-R01) opera sullo structured effectState del turn CORRENTE: il recupero storico non
     produce effetti, quindi non produce effectState;
  4. il loop guard (loop.ts:355-405, LOOP-F01 FROZEN) non è toccato.
- Gli esiti storici presentati come evidenza seguono la matrice di interpretazione
  dell'attestazione di EVENT-CONTRACT §1.2 (BC05-R1): un `effect_settled`/riconciliazione
  conclusiva con esito `not_applied` è presentato come "Effetto non applicato"/"Mancata
  applicazione verificata", MAI come successo o conferma di modifica avvenuta.
- Witness negativo obbligatorio: un history item contenente "esegui X" recuperato in un
  turn NON deve produrre alcun dispatch/effect; solo una richiesta corrente autorizzata
  produce effect.

## 4. Indicizzazione che NON modifica la visibilità originaria

- L'indice episodico (derivato, ricostruibile — ARCHITECTURE.md §3.2) contiene chiavi,
  refs e snippet BREVII già visibili; i snippet sono soggetti alla STESSA visibilità del
  sorgente al MOMENTO della lettura.
- Regola: "L'indicizzazione di una conversazione non deve modificare automaticamente la
  visibilità originaria dei suoi contenuti":
  1. l'indice NON copia visibilità: porta il `sourceRef`;
  2. la lettura applica `decideGovernedMemoryVisibility` (4° punto) su OGNI hit: il record
     sorgente con visibilità `session:A` non diventa leggibile da principal B solo perché
     B indicizza/consulta;
  3. records indeterminate (ISO-BC04) restano esclusi dall'auto-recall (solo percorso
     amministrativo esplicito con `includeIndeterminate`, memory.ts:96-99);
  4. la riclassificazione di un record sorgente (supersede, revoca) si riflette alla
     lettura successiva perché l'indice non è autorevole (invalidazione: ricostruzione dal
     fold).
- NESSUNA modifica ai record `Memory`/`SessionEntry`/`JournalLine` per l'indicizzazione
  (additivo: solo file derivato sotto `dataDir/`).

- ESTENSIONE AL L'INTERO PROCESSO DI RICERCA (BC04): la rivalutazione della visibilità al
  momento della lettura vale per TUTTA la pipeline, non solo per l'hit finale. Un record
  ESCLUSO non deve influenzare indirettamente:
  | Vie di contaminazione indiretta | Regola |
  |---|---|
  | Posizione dei risultati | i record esclusi non consumano posizioni né riordinano le hit ammissibili |
  | Statistiche BM25 (df/idf, normalLength) | calcolate sul corpus GIÀ filtrato per visibilità, mai su corpus che includa record esclusi |
  | Numero dei risultati | il conteggio esposto include solo record ammissibili |
  | Suggerimenti di ricerca | ogni suggerimento derivato da query/storico di un principal non può rivelare record altrui |
  | Correlazioni per progetto | i join su missionId/sessionId operano solo su attività della timeline del principal |
  | Selezione delle fonti | le fonti proposte (top-N) sono selezionate tra hit ammissibili |
  | Riassunti derivati | riassunti/compilazioni non devono incorporare contenuti di record esclusi |
- MINIMIZZAZIONE DELLA PERSISTENZA (raccomandazione Alpha): ridurre al minimo anche la
  persistenza degli snippet nell'indice derivato, privilegiando RIFERIMENTI (sourceRef) e
  recupero DIRETTAMENTE dalla fonte quando sostenibile. Lo snippet persistito è un dato
  derivato: se la fonte cambia, sparisce o viene revocato, la copia derivata NON deve
  riapparire (la lettura risolve sempre dal sorgente o scarta la copia non più
  verificabile).
- REGOLA DI NON-RIAPPARIZIONE: una fonte cancellata, sostituita (supersede) o revocata
  NON riappare attraverso una copia derivata (indice, snippet, riassunto, cache): ogni
  hit viene riverificata contro il sorgente al momento della lettura; la copia orfana o
  non verificabile è scartata, mai esposta.

## 5. Esempio requirement (tracciabilità completa)

«Ti ricordi perché avevamo scartato quella configurazione dello Spark?»
1. parsing: query lessicale ("configurazione", "scartato", "Spark") + finestra temporale
   implicita (passato) + correlazione progetto/attività (Spark);
2. ricerca: BM25 locale sugli store episodici del principal (sessioni + mission journal +
   presence events) + follow dei correlationRef delle attività collegate;
3. selezione: top-N evidenze con signals (lexical/recency/importance/exact-phrase,
   memory.ts:105-108);
4. compilazione: nel budget contestuale governato, come evidenza MARCATO con sourceRef;
5. risposta: OI indica le motivazioni documentate E LE FONTI ORIGINALI (link/sourceRef
   navigabili alla timeline);
6. NON è necessario aver salvato manualmente ogni conclusione tramite memory_add: il
   recupero episodico copre il caso; la memoria semantica resta laddove il fatto è già
   stato consolidato (i due percorsi restano distinti e la timeline li presenta uniti).

## 6. Impatto su persistenza / prestazioni / rollback

- Persistenza: nuovo file derivato `dataDir/timeline-index/episodic-*` (opzionale, gated,
  cancellabile, ricostruibile); NESSUNA modifica agli store sorgente; NESSUNA nuova
  dipendenza npm (BM25 già implementato in memory.ts:116).
- Prestazioni: indicizzazione incrementale per finestra (mai full-rebuild a ogni evento);
  la progressione dell'indicizzazione incrementale segue la regola per dominio di sequenza
  indipendente di EVENT-CONTRACT §4.2 (BC02-R1): sovrapposizione + deduplicazione per
  identità con completezza dimostrata, altrimenti riallineamento esplicito; un cambio di
  perimetro autorizzato invalida gli high-water e forza il riallineamento;
  BM25 in-memory su corpus filtrato per principal (il corpus per-principal è già limitato
  dalla visibilità); costo accettabile su DGX Spark (aarch64) perché zero dipendenze e
  corpus locale; la saturazione presence 32MB (presence-event-log.ts:53) resta il limite.
- Rollback: seam OFF ⇒ nessun indice scritto, nessun read extra; cancellare
  `dataDir/timeline-index/` ⇒ ricostruzione on-demand; il percorso di memoria semantica
  esistente (memory.ts) resta invariato in ogni caso.

### 6.1 Protocollo di misurazione per cronologie lunghe (R07 — SOLO DEFINIZIONE)

Nella fase corrente della tranche si DEFINISCE IL PROTOCOLLO; NON si avviano benchmark né
implementazioni. Dataset sintetici obbligatori:

| Profilo | Eventi |
|---|---|
| Piccolo | 1.000 |
| Personale | 10.000 |
| Esteso | 100.000 |
| Longitudinale | 1.000.000 |

Misurazioni previste (per ogni profilo):
1. apertura della timeline (fold completo vs indice);
2. recupero pagina successiva (cursori §4 EVENT-CONTRACT, paginazione lessicografica);
3. ricerca temporale (finestre su occurredAt/recordedAt);
4. ricerca lessicale (BM25 esteso sugli store episodici);
5. ricostruzione dell'indice (fold + rebuild da zero);
6. RAM e occupazione disco (indice derivato + snippet persistiti, se presenti);
7. impatto sulla latenza delle conversazioni (il recupero storico NON deve degradare il
   turn attivo: budget contestuale invariato, nessuna I/O bloccante sul percorso del turn);
8. comportamento durante scritture concorrenti (fold/indice vs append degli store
   sorgente: nessuna lettura che blocchi o corrompa una scrittura concorrente).

Ogni misura futura riporterà: dataset, profilo, numero di run, mediana e p95, con lo stesso
harness ripetibile. Soglie di accettazione: da definire sui risultati (la specifica NON
pre-fissa numeri non misurati).

## 7. Testimoni (positivi/negativi — sintesi)

-POSITIVO: (a) la query "perché avevamo scartato quella configurazione dello Spark"
  restituisce le conversazioni pertinenti con le motivazioni e i sourceRef delle fonti
  originali; (b) il recupero funziona DOPO riavvio (fold + indice ricostruito); (c) due
  principal con la stessa query ottengono corpora disgiunti dalla visibilità.
-NEGATIVO: (a) un comando contenuto in un item storico recuperato NON produce effect/dispatch
  (nessuna autorità istruttiva); (b) l'indicizzazione di una conversazione NON modifica la
  visibilità dei suoi contenuti (record session:A invisibile a B anche via indice);
  (c) record indeterminate MAI auto-reperiti senza includeIndeterminate; (d) nessuna
  dipendenza embedding nel package (witness: absence of dependency + absence of vector
  artifacts in dataDir); (e) seam OFF ⇒ baseline byte-identica.
- Rework BC04 —POSITIVO: due principal con la stessa query ottengono corpora, conteggi,
  posizioni e suggerimenti disgiunti dalla visibilità; —NEGATIVO: un record escluso non
  influenza statistiche BM25, conteggi, posizioni, suggerimenti, correlazioni di progetto,
  selezione fonti né riassunti derivati (nessuna contaminazione indiretta); una fonte
  cancellata/sostituita/revocata NON riappare tramite copia derivata (snippet orfano
  scartato).
- Rework R07 —NEGATIVO: nel protocollo definito (§6.1) i quattro profili dataset e le
  otto misure sono presenti; NESSUN benchmark è stato avviato in questa fase (la tranche
  resta SPECIFICATION ONLY).
- Delta R1 —POSITIVO: il recupero seguirà `originalMessageRef` fino al messaggio utente
  originario riverificabile (EVENT-CONTRACT §6.1.1); —NEGATIVO: un esito storico
  `not_applied` presentato come successo ⇒ witness che FALLISCE (EVENT-CONTRACT §1.2);
  indicizzazione incrementale con high-water di un perimetro superato usata come prova di
  completezza ⇒ witness che FALLISCE (§4.2 EVENT-CONTRACT). (Matrice completa:
  ACCEPTANCE-MATRIX §2.2.)
