# OI-CONT-001 — Architettura: timeline personale unificata (read projection governata)

Tranche: OI-CONT-001 — Personal Continuity & Unified Timeline.
Stato: SPECIFICATION ONLY — nessuna implementazione, nessuna modifica al codice di produzione.
Branch documentale: `docs/oi-cont-001-specification` (derivato da `feat/oi-ui-001-experience-redesign`).

## 1. Principio fondante

La timeline personale unificata (CONT-01) è una **read projection governata** sugli store
esistenti. NON è un secondo archivio autorevole degli eventi. Ogni fatto resta autorevole
nel suo store sorgente (sessioni, mission journal, presence event log, delivery ledger,
audit, memoria, jobs). La projection:

1. **non scrive mai negli store sorgente** durante una consultazione;
2. è **ricostruibile da zero** dopo ogni riavvio (fold dei sorgenti, disciplina writer==fold
   già presente in `MissionJournal.foldLines` e `foldEventLines`);
3. è **invalidabile**: ogni indice derivato è cancellabile e ricomponibile;
4. **rivaluta le autorizzazioni a ogni lettura** (mai un filtro calcolato e cachato una
   sola volta);
5. non introduce dipendenze dalla disponibilità del modello (consultabile senza provider
   cognitivo, come già `consultStatus()` in `p19-continuity.ts`);
6. non diventa un percorso di fusione indiscriminata: il contenuto recuperato eredita la
   visibilità della sorgente, mai i privilegi del lettore (ISO-BC01..13 FROZEN).

## 2. Livelli (stratificazione)

| Livello | Nome | Cosa contiene | Store sorgente (autorevole) |
|---|---|---|---|
| L1 | Identità persistente | identità assistente, binding principal↔contesto, pairing, profili device | `AssistantIdentityStore` (ordis-identity.ts:102), `PrincipalContextBindingStore` (ordis-identity.ts:356), `PairingStore` (pairing.ts:51), `DeviceProfiles` (deviceprofiles.ts:25) |
| L2 | Timeline principale | la read projection unificata (CONT-01/02/03) | derivata: `SessionsStore` entries, `MissionJournal` (journal.jsonl), `PresenceEventLog` (presence-events.jsonl), `NotificationDeliveryStore`, `AuditStore` tail, `MemoryStore` |
| L3 | Contesto attivo | contesto cognitivo della conversazione in corso, snapshot ombra | chat.ts context compilation + `shadow.ts` (snapshot BC11 via `decideGovernedMemoryVisibility`) |
| L4 | Memoria persistente | fatti bitemporali, visibilità governata, BM25+recency | `MemoryStore` (memory.ts:138), `decideGovernedMemoryVisibility` (memory-visibility.ts:44) |
| L5 | Sessioni operative | sessioni legacy/governate, minion, job scheduler | `SessionsStore` (sessions.ts:26), `agents.ts` minions.json:122, `SchedulerRuntime` (scheduler.ts:50) |

La projection L2 vive SOPRA L1/L5 e LEGGE L3/L4 come fonti di eventi; NON sostituisce
nessun livello. L'audit tecnico (fonte `AuditStore`) NON diventa automaticamente contenuto
della timeline personale: entra solo se un evento audit è già un fatto di continuità
dell'utente (es. una revoca che riguarda l'utente), altrimenti resta escluso (vedi
OI-CONT-001-AUTHORITY-AND-VISIBILITY.md §6).

## 3. Componenti proposti (tutti seam-gated, ADDITIVI)

### 3.1 `PersonalTimelineProjection` (nuovo modulo proposto)
Percorso proposto: `packages/gateway/src/core/personal-timeline.ts`.
- Composition via **opzione FUNZIONE su opts** del gateway (seam pattern obbligatorio):
  `personalTimeline?: { enabled: true; ... }` — ASSENTE ⇒ baseline byte-identica (nessun
  modulo composto, nessuna write, nessun read extra); PRESENTI ⇒ additivo, reversibile,
  fail-closed (riconoscimento governato corrotto ⇒ rifiuto esplicito, mai allow).
- Modello di composizione: identico alla disciplina di `p19-continuity.ts` (gate risolto
  UNA volta in campo privato, letto in un unico punto `#refuseIfDisabled`; il modulo NON
  è importato dal percorso di produzione senza gate).
- Letture: SOLO through le API read esistenti:
  - `SessionsStore.get/list` (sessions.ts:56-74) per le entries di sessione;
  - `MissionJournal.inspect(stateDir)` (mission-journal.ts:1036-1053) — ispezione read-only
    SECONDARIA che non prende mai il lock writer (B-N04);
  - `PresenceEventLog` fold/`foldEventLines` (presence-event-log.ts:219) per gli eventi
    presence normalizzati (identità EI-12/EI-13 già runtime-stamped);
  - `NotificationDeliveryStore.listAll` (ordis-integration.ts:669/683) per le consegne;
  - `AuditStore.tail` (audit.ts:37) per gli eventi audit ammissibili (vetrina separata);
  - `MemoryStore.list/search` (memory.ts:138/245) per i fatti semantici collegati.
- Ogni riga proiettata porta `sourceRef` (riferimento strutturato allo store sorgente:
  `session:<id>#<seq>`, `journal:<missionId>#<seq>`, `presence:<seq>`, `delivery:<id>`),
  così ogni elemento è riconducibile alla richiesta originale (CONT-02) senza duplicare
  contenuti.
- VISIBILITÀ DERIVATA (BC01): per gli store che non possiedono direttamente
  `MemoryVisibility`, la visibilità è derivata da evidenze minime obbligatorie secondo la
  tabella normativa in OI-CONT-001-AUTHORITY-AND-VISIBILITY.md §1.4 (SessionEntry,
  MissionJournal, PresenceEvent, NotificationDelivery, Memory, Collaboratore, Scheduler).
  La visibilità derivata non amplifica mai quella della sorgente; evidenza insufficiente
  ⇒ esclusione prudenziale (fail-closed).

### 3.2 `TimelineIndex` (indice derivato, opzionale, ricostruibile)
- Solo se le prestazioni lo richiedono: indice locale (file derivato sotto
  `dataDir/timeline-index/`) con chiavi di ordinamento e filtri (principalRef,
  sessionRef, eventKind, finestra temporale).
- VINCOLI: mai autorevole; cancellabile in qualsiasi momento; ricostruito al boot o on-demand
  con fold dei sorgenti; validato structuralmente come `validateEventLine`/`validateLine`
  (una regola: writer==fold==inspection); invalidazione esplicita su revoca visibilità
  (la cache NON sopravvive a un cambio di autorità: pattern live-getter già usato per la
  policy P17 in p18-ingress-seam.ts — "LIVE policy getter, no per-turn re-injection").
- CONTENUTO MINIMO (BC04, Alpha): l'indice privilegia RIFERIMENTI (chiavi canoniche +
  `sourceRef`) e recupero direttamente dalla fonte; gli snippet persistiti sono
  minimizzati al minimo sostenibile. Una fonte cancellata, sostituita o revocata non
  riappare attraverso una copia derivata: ogni hit è riverificata contro il sorgente alla
  lettura e la copia orfana è scartata.
- NESSUN embedding, NESSUNA dipendenza vettoriale (ALPHA2-K01 rinviato; vincolo DGX Spark
  aarch64 — vedi OI-CONT-001-HISTORICAL-RETRIEVAL.md).

### 3.3 Superficie di consultazione (RPC)
- Nuovo metodo RPC proposal-only: `Methods.TimelineQuery` (cursori paginati, vedi
  OI-CONT-001-EVENT-CONTRACT.md §4) che passa dal PERCORSO GOVERNATO (E-RC01 shared seam,
  gateway.ts:~3729) e NON dal percorso legacy.
- `chat.history` (gateway.ts:4965-4987) resta INVARIATO: continua a rifiutare le sessioni
  governate (D-W04-R) e a servire solo sessioni non governate. La timeline governata NON
  passa da lì (nesso secondo percorso di fusione indiscriminata — ISO FROZEN).

## 4. Primitive esistenti riutilizzabili (nessuna seconda implementazione)

| Primitiva | File | Ruolo nella projection |
|---|---|---|
| `SessionsStore` (create/append/get/list/search/remove) | packages/core/src/sessions.ts:26-171 | persistence per-store; `atomicWrite` 0o600 (sessions.ts:44-54); search substring legacy (95-125) ESclude le governate via filtro gateway (gateway.ts:4960-4968) |
| `MissionJournal` + `JournalLine`/`JournalKind` | packages/core/src/mission-journal.ts:40-57,101-108,881 | stato missione durabile; `inspect` read-only (1036-1053); effectState `applied|not_applied` (62) |
| `PresenceEventLog` + `EventLogLine`/`validateEventLine`/`foldEventLines` | packages/core/src/presence-event-log.ts:132-259 | log eventi append-only con lock, saturazione, compaction EI-16 |
| `PresenceEvent` (eventId, causedBy, dedupKey, coalescenceKey, recordedAt, governed) | packages/core/src/presence-normalizer.ts:127-152 | identità occurrence/consegna/coalescenza già runtime-stamped (EI-12/EI-13) |
| `DelegationAdmission` (+ `delegationContentHash`) | packages/core/src/ordis-contracts.ts:168-205 | identità idempotente della delega: principalId, idempotencyKey, contentHash, missionId, authorityCeiling, deadlineAt |
| `NotificationDelivery` + `NotificationDeliveryStore` | packages/core/src/ordis-contracts.ts:526-546; ordis-integration.ts:501,669-691 | ciclo di consegna con evidenza di trasporto (CF-D04); destinazione `session:` |
| `decideGovernedMemoryVisibility` | packages/gateway/src/core/memory-visibility.ts:44-63 | UNA decisione di visibilità riusata ai 3 punti governati; la timeline la riusa come 4° punto (read-time re-check) |
| `MemoryStore` BM25+recency+importance+exact-phrase | packages/core/src/memory.ts:115-135,245-302 | ricerca lessicale deterministica zero-dependency (già usata per memoria semantica) |
| `AssistantIdentityStore` / `PrincipalContextBindingStore` | packages/gateway/src/ordis-identity.ts:102,356 | identità+binding; `coreContextSessionId` per-principal (CF-D02: mai sessione condivisa) |
| `readPersistedGovernedSessionRegistry` | packages/gateway/src/ordis-identity.ts:1248-1285 | riconoscimento persistito non-downgrade delle sessioni governate |
| `PairingStore` / `DeviceProfiles` | packages/core/src/pairing.ts:51; deviceprofiles.ts:25 | dispositivi accoppiati (governedAt F-BC03), profili per-device |
| `SchedulerRuntime` + jobs persistiti | packages/gateway/src/scheduler.ts:13-50 | attività programmate come eventi di continuità (TS-5/TS-8 in presence-temporal-scheduler.ts:21-26) |
| `AuditStore` | packages/gateway/src/audit.ts:15-47 | trail append-only con rotazione ~1MB; tail read-only |
| `p19-continuity` (createP19Continuity) | packages/gateway/src/p19-continuity.ts:844 | modello di orchestrazione continuity gated (da riusare come riferimento di disciplina, NON forkato) |
| `p18-ingress-seam` / `ordis-channel-ingress` | packages/gateway/src/p18-ingress-seam.ts; ordis-channel-ingress.ts:1-60 | seam ingress multicanale: la timeline CONSUMA i risultati, non crea una seconda autorizzazione |

## 5. Punti di integrazione (file:line verificati read-only)

1. **gateway.ts:4276-4285** — commento "sessions: persistent and shared across devices —
   all views the same log" + filtro `#governedSessionSetOrThrow`: la projection si aggancia
   qui come superficie GOVERNATA aggiuntiva (non tocca i surface legacy).
2. **gateway.ts:4378** — `sessions.create("Ordis","main","core")`: la sessione `main` legacy
   resta la sessione core dell'installazione; sotto percorso governato la risoluzione
   avviene via `PrincipalContextBindingStore.coreContextSessionId` (vedi
   OI-CONT-001-AUTHORITY-AND-VISIBILITY.md §7).
3. **gateway.ts:4965-4987** — `Methods.ChatHistory`: invariato; la timeline NON passa da qui.
4. **gateway.ts:3724-3727 / ~3729+** — `#refuseGovernedSession` + E-RC01 shared seam
   (serializzazione per-sessione `#serializeSession`): la consultazione timeline governata
   usa la stessa risoluzione principal e, se serve stato mutante, la stessa serializzazione.
5. **presence-gateway.ts:228-244** — `grants: GrantsStore` (A-5: unica fonte di
   autorizzazione) e seam `delegatedWorkerResultCapture` (P1-R05/G10): la projection legge
   i risultati worker catturati dal result della chat seam (mai ri-derivati).
6. **presence-gateway.ts:4070-4078** — cattura G10 + audit `ordis.launch.worker_result`:
   punto di integrazione per gli eventi "risultato disponibile" della timeline (CONT-02).
7. **ordis-integration.ts:1234-1245** — notifica generica `[ordis notification] mission …
   event … (delivery …)`: la projection la sostituisce come PRESENTAZIONE (link navigabile
   alla richiesta originale) senza toccare il meccanismo di consegna.
8. **memory-visibility.ts:44-63** — riuso come filtro di visibilità a ogni lettura timeline.
9. **p19-continuity.ts:1-85** — disciplina di riferimento per il gate (solo modello).

## 6. Lacune effettivamente riscontrate (verificate read-only)

1. **Nessuna cronologia unificata autorizzata**: `chat.history` è per-sessione e rifiuta
   le governate (gateway.ts:4965-4987); `sessions.search` è substring legacy e ESCLUDE le
   sessioni governate (gateway.ts:4960-4968 + sessions.ts:95-125). MANCA la read projection.
2. **MANCA il link messaggio→subsession**: la lineage mission-level esiste via
   `DelegationAdmission` (ordis-contracts.ts:168-200) ma non esiste un identificatore di
   messaggio che colleghi una entry di sessione alla subsession del minion. La specifica
   DEFINISCE il riferimento logico `originalMessageRef` (forma `session:<sessionId>#<seq>`,
   EVENT-CONTRACT §6.1.1) e DICHIARA ESPPLICITAMENTE la necessità di un'estensione
   additiva futura (campo opzionale su DelegationAdmission); nessuna modifica ai contratti
   congelati in questa fase.
3. **MANCA correlazione messaggio-level** di delega/risultato/notifica: la cattura G10
   esiste (presence-gateway.ts:4070-4078) e la notifica generica esiste
   (ordis-integration.ts:1234) ma i tre non sono correlati da un correlationRef stabile.
4. **MANCA aggregazione ingressi multicanale in UNA main timeline**: gli adapter
   telegram/whatsapp sono dev-only opt-in (production_cutover BLOCKED); i seam
   p18-ingress-seam.ts / ordis-channel-ingress.ts esistono ma non producono una timeline
   unica per principal.
5. **MANCA indicizzazione delle entry di sessione** per il recupero storico (solo substring
   search legacy; la BM25 di memory.ts copre la memoria semantica, NON le conversazioni).
6. **Continuità multidispositivo PARTIAL**: `PairingStore`, `DeviceProfiles`, log condiviso
   (gateway.ts:4276-4277) e `p19-continuity.ts` (gated experimental) esistono ma non
   coprono lo stato di lettura dell'utente né la distinzione stato-globale/stato-device.

## 7. Compatibilità con i contratti congelati

- **Seam pattern**: ogni componente nuovo è un'opzione FUNZIONE su opts; ASSENTE ⇒
  baseline byte-identica; PRESENTI ⇒ additivo/reversibile/fail-closed.
- **EffectClass**: solo `idempotent|non_idempotent|unknown` (mission-journal.ts:60) — la
  projection NON introduce nuove classi.
- **AUTH-06 live dispatch gate**: mai rilassato — la timeline è read-only e non dispatcha.
- **E001 WhatsApp private-only refusal**: FROZEN — la projection non modifica l'ingress.
- **ISO-BC01..13 memoria**: FROZEN — la timeline riusa `decideGovernedMemoryVisibility`;
  il contenuto recuperato eredita la visibilità della sorgente; l'audit tecnico non
  confluisce automaticamente; nessuna fusione indiscriminata.
- **D-W04-R persisted non-downgrade**: le sessioni governate restano rifiutate dai surface
  legacy; la projection è una superficie governed aggiuntiva.
- **CF-D01/CF-D02**: le costanze dell'admission (task originale, owner, ceiling, deadline,
  budget) sono lette per valore, mai ricostruite.
- **Nessun nuovo store autorevole**: solo file derivati ricostruibili (indice) sotto
  `dataDir/`, mai in `.oi-sync-private/` (fuori dal repo, mai committato).

## 8. Impatto sulla persistenza

- NESSUNA migrazione degli store sorgente; NESSUNA modifica allo schema di
  `JournalLine`/`EventLogLine`/`SessionEntry`/`NotificationDelivery`.
- Nuovo (opzionale, gated): `dataDir/timeline-index/` (derivato, cancellabile,
  ricostruibile; mai autorevole) e, se necessario, uno stato di cursoli efemero per
  sessione di consultazione (non durabile).
- Disciplina di scrittura: la projection NON scrive durante una consultazione; le uniche
  scritture ammissibili sono l'indice derivato (con la stessa disciplina atomicWrite 0o600
  di sessions.ts:44-54) e l'audit delle letture rifiutate (pattern `sessions.governed_refusal`,
  gateway.ts:3717-3721).

## 9. Impatto sulle prestazioni

- Letture timeline = fold dei sorgenti: costo O(n) sul numero di righe lette; mitigato da
  (a) finestre temporali nei cursori, (b) indice derivato opzionale, (c) `MissionJournal.inspect`
  che è già read-only senza lock (mission-journal.ts:1036-1053).
- NESSUNA affermazione di "stesso costo" rispetto alla memoria fattuale (R07): una
  cronologia episodica può essere molto superiore a una memoria fattuale. Il protocollo di
  misurazione (profili dataset 1.000 / 10.000 / 100.000 / 1.000.000, otto misure
  obbligatorie) è definito in OI-CONT-001-HISTORICAL-RETRIEVAL.md §6.1; in questa fase
  della tranche SOLO DEFINIZIONE del protocollo, nessun benchmark avviato.
- Nessuna dipendenza dal modello: la consultazione NON invoca mai il provider cognitivo
  (come `consultStatus()` in p19-continuity.ts).
- Vincolo DGX Spark (aarch64): indicizzazione locale leggera (BM25 in-memory come
  memory.ts:116, zero dipendenze); NESSUN embedding, NESSUNA libreria vettoriale.
- La saturazione del log presence (PRESENCE_LOG_DEFAULT_MAX_BYTES 32MB,
  presence-event-log.ts:53) resta il limite invalicabile; la projection non lo alza.

## 10. Strategia di rollback

1. **Gate off**: rimuovere l'opts `personalTimeline` ⇒ il modulo non è composto ⇒ il
   comportamento di produzione è byte-identico (verbatim della baseline).
2. **Indice**: cancellare `dataDir/timeline-index/` ⇒ ricostruzione on-demand al boot
   successivo; nessun dato sorgente toccato.
3. **RPC**: il metodo `TimelineQuery` è additivo; i client che non lo invocano non notano
   nulla; la rimozione del metodo RPC non intacca gli altri metodi.
4. **Nessun down-grade necessario**: poiché gli store sorgente non vengono mai modificati
   dalla projection, il rollback non richiede migrazioni inverse.
5. Ogni fase di un'eventuale implementazione futura deve avere il proprio witness
   (positivo+negativo) e la classificazione in `scripts/g001-test-manifest.json` (blob LF
   puri, 0 CR) — la specifica NON introduce test né manifest changes.

## 11. Testimoni (sintesi; matrice completa in OI-CONT-001-ACCEPTANCE-MATRIX.md)

- Positivo: con seam ON, una richiesta→delega→risultato completato dopo riavvio appare
  nella timeline con link navigabile alla richiesta originale, senza invocare il modello.
- Negativo: con seam OFF, byte-identity della baseline (nessun file nuovo, nessun read
  extra); con recognition governata corrotta, la consultazione FALLA CLOSED con rifiuto
  esplicito (mai allow); un contenuto con visibilità non ammissibile non appare MAI,
  nemmeno via indice; l'audit tecnico non compare nella timeline personale se non
  esplicitamente ammesso.
- Rework (sintesi; matrice completa in OI-CONT-001-ACCEPTANCE-MATRIX.md §2.1): visibilità
  derivata per ogni sorgente con esclusione prudenziale (BC01); paginazione lessicografica
  sulla chiave completa con cursore legato al contesto e rivalutazione per pagina (BC02);
  deduplicazione normativa a quattro righe e correlazione causale mai inventata (BC03);
  nessuna contaminazione indiretta della ricerca e nessuna riapparsione di copie derivate
  (BC04); stati di verifica derivati da evidenze indipendenti (BC05); separazione dei sei
  piani di stato multidispositivo (R06); protocollo prestazionale definito senza benchmark
  (R07).
- Delta R1 (sintesi; matrice completa in OI-CONT-001-ACCEPTANCE-MATRIX.md §2.2):
  progressione incrementale per dominio di sequenza indipendente con sovrapposizione +
  deduplicazione dimostrata o riallineamento esplicito (BC02-R1; EVENT-CONTRACT §4.2);
  `originalMessageRef` come identità logica del messaggio originario con estensione
  additiva futura dichiarata (BC03-R1; EVENT-CONTRACT §6.1.1); interpretazione vincolante
  dell'attestazione conclusiva — conclusiva NON dimostra da sola l'applicazione (BC05-R1;
  EVENT-CONTRACT §1.2).
