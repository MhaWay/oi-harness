# OI-CONT-001 — Autorità e visibilità: le 5 dimensioni, revoca, sessione main

Stato: SPECIFICATION ONLY. This document defines CONT-03 (continuità multicanale) e la
precisazione sulla sessione main, coordinandosi con i contratti congelati (ISO-BC01..13,
D-W04-R, E001, AUTH-06) e con la draft PR #5 feat/whatsapp-qr-scoped-access.

## 1. Le cinque dimensioni indipendenti e vincolanti (CONT-03)

Ogni fatto della timeline è classificato su CINQUE dimensioni indipendenti. Una
dimensione NON autorizza l'altra: la timeline le consuma tutte e cinque a ogni lettura.

### 1.1 Origine (dove è arrivata la richiesta)
- Primitive riutilizzabili: `PresenceEventOrigin` (kind/trust/principalId/serviceId/deviceId,
  presence-normalizer.ts:112-121 — runtime-stamped, il chiamante NON può forgiare);
  `p18-ingress-seam.ts` (WhatsApp boundary → P18 identity hierarchy → governed turn, reply
  sullo STESSO boundary di trasporto); `ordis-channel-ingress.ts:1-60` (E-N03: gli adapter
  NON invocano MAI il runtime cognitivo direttamente; lifecycle in ordine: principal+binding
  verificato host-side → contesto scoped → scheduling/aggregazione → autorità+durabilità →
  quiescence+non-downgrade).
- Lacune riscontrate: gli adapter telegram/whatsapp sono dev-only opt-in (production_cutover
  BLOCKED); E001 WhatsApp private-only refusal è FROZEN e la specifica NON lo tocca.
- Esempio requirement: messaggio personale (Manu da WhatsApp verificato) → Origine=whatsapp
  verified, e la timeline personale + promemoria + consultabilità dal computer discendono
  dalle altre quattro dimensioni, NON dall'origine da sola.

### 1.2 Identità (chi ha effettuato la richiesta)
- Primitive: `AssistantIdentityStore` (ordis-identity.ts:102), `PrincipalContextBindingStore`
  (ordis-identity.ts:356; `principalId` HOST-DERIVED dall'AuthCtx runtime, mai una stringa
  del chiamante), `PairingStore` (pairing.ts:51; device secret hashed at rest,
  `governedAt` F-BC03 monotono non-downgrade), `DeviceProfiles` (deviceprofiles.ts:25).
- Regola: la timeline NON risolve identità dai metadati del messaggio; solo dal binding
  verificato. Un messaggio di terzi (cliente autorizzato) ha Identità=TERZO: la richiesta
  può essere RIPORTATA nella timeline del proprietario nei limiti consentiti (1.4), ma
  l'identità che firma eventuali decisioni resta il proprietario (es. invio del preventivo
  = decisione distinta, mai implicita).

### 1.3 Autorità (cosa può autorizzare il richiedente)
- Primitive: `GrantsStore` è l'UNICA fonte di autorizzazione (presence-gateway.ts:228-231,
  A-5: il presence plane NON crea mai un nuovo grant type o store); `DelegationAdmission.authorityCeiling`
  (ordis-contracts.ts:181) con `computeLaunchAuthority` = intersezione A_admission ∩
  A_current, SHRINK ONLY (p19-continuity.ts chain step 4); P17AdminPolicyStore CAS con
  live document reader (nessuna cache, p18-ingress-seam.ts); AUTH-06 live dispatch gate
  FROZEN (mai rilassato).
- Regola: una concessione/revoca tra due turni è onorata alla VALUTAZIONE SUCCESSIVA
  (live getter); la timeline non ha voce in capitolo sull'autorità: la LEGGE e la PRESENTA.

### 1.4 Visibilità (chi può consultare il contenuto)
- Primitive: `MemoryVisibility` (memory.ts:61-70) e `decideGovernedMemoryVisibility`
  (memory-visibility.ts:44-63) — UNA decisione, oggi 3 call site governati (chat.ts BC09,
  shadow.ts BC11, execution-adapter.ts BC13); la timeline la riusa come 4° punto senza fork (structural uniformity requirement, memory-visibility.ts:6-8).
- Regole ereditate invariate: seam !== true ⇒ undefined ⇒ baseline verbatim; allow list =
  personal(pid concreto)? + session(sid concreta)?; writeScope = session(sid) se concreta,
  altrimenti NESSUNA visibilità ⇒ indeterminate ⇒ fail-closed; ISO-BC04: record con
  visibilità indeterminate MAI auto-recalled (solo percorso amministrativo esplicito);
  ISO-BC12: personal SENZA id concreto non è wildcard.
- Esempio requirement: conversazione di gruppo NON diventa implicitamente memoria personale
  globale — un evento di gruppo ha visibilità di gruppo/sorgente; la sua comparsa nella
  timeline personale dipende dalla visibilità EREDATATA, mai dal fatto che il lettore sia
  il proprietario.

- DERIVAZIONE DELLA VISIBILITÀ PER GLI STORE PRIVI DI `MemoryVisibility` (BC01, tabella
  normativa): gli store sorgenti che non possiedono direttamente la visibilità governed la
  derivano da evidenze minime obbligatorie:

| Sorgente | Evidenza minima di visibilità |
|---|---|
| SessionEntry | Binding verificato e autorizzazione alla sessione |
| MissionJournal | Proprietà e ambito della missione |
| PresenceEvent | Provenienza autenticata e policy applicabile |
| NotificationDelivery | Destinatario autorizzato e contenuto consultabile |
| Memory | Visibility originale e decisione ISO |
| Collaboratore | Relazione autorizzata con missione e risultato |
| Scheduler | Proprietario e ambito del job |

  Regole vincolanti:
  1. la visibilità DERIVATA non può AMPLIARE quella della sorgente (è un vincolo al
     massimo: al più equivalente, mai più larga);
  2. evidenza INSUFFICIENTE ⇒ ESCLUSIONE PRUDENZIALE dell'evento (fail-closed, mai allow
     di default, coerente con ISO-BC04 per gli indeterminate);
  3. la derivazione è una funzione pura delle evidenze della sorgente: nessuna
     dipendenza dall'identità del lettore (il lettore non amplifica la visibilità).

### 1.5 Destinazione (dove può essere comunicato il risultato)
- Primitive: `NotificationDelivery.destinationRef` (ordis-contracts.ts:531-533: superficie
  autorizzata scoped per principal — MAI un'identità canale grezza inferita dai metadati);
  transizioni congelate event_received → delivery_reserved → sent → acknowledged, ogni stato
  → delivery_uncertain (ordis-contracts.ts:544-546); acknowledge RICHIEDE evidenza di
  trasporto correlata (CF-D04); `deliverToSession` + check "la destinazione appartiene al
  core context governato del principal" (ordis-integration.ts:1234-1245).
- Regola: la timeline PRESENTA lo stato di consegna (reserved/sent/acknowledged/uncertain)
  con i refs; NON decide destinazione nuove (solo il percorso di notifica esistente lo fa).

## 2. Matrice esempi del requisito (tracciabilità)

| Esempio | Origine | Identità | Autorità | Visibilità | Destinazione |
|---|---|---|---|---|---|
| Messaggio personale Manu da WhatsApp verificato | whatsapp verified (E001 private-only FROZEN) | Manu (binding host-derived) | ceiling del binding (GrantsStore/P17) | personal + session concrete | timeline personale + promemoria + computer (destinationRef session:) |
| Messaggio di terzi (cliente autorizzato) | canale del cliente | cliente (TERZO) | autorizzazione del cliente ≠ autorità del proprietario | riportata nella timeline del proprietario SOLO nei limiti consentiti dalla visibilità ereditata | invio preventivo =Decisione distinta del proprietario (mai implicita) |
| Conversazione di gruppo | gruppo | membri | policy del gruppo | gruppo (NON globale personale di per sé) | nessuna promozione automatica a memoria personale globale |

## 3. Rivalutazione delle autorizzazioni alla lettura

- OGNI lettura timeline (RPC `TimelineQuery` proposal-only) rivaluta:
  1. il principal runtime-risolto (AuthCtx, mai params);
  2. il binding corrente (`PrincipalContextBindingStore.getBinding` +
     `isPrincipalResolvable` — un principal non più risolvibile ha contesto INACCESSIBILE,
     fail closed, mai ri-bind silenzioso: ordis-identity.ts:296-303);
  3. la visibilità via `decideGovernedMemoryVisibility` (4° punto, stesso input shape);
  4. il riconoscimento sessioni governate (`#governedSessionSetOrThrow`, gateway.ts:4030) —
     recognition corrotta ⇒ FAIL CLOSED.
- NESSUNA cache di esito autorizzazione oltre la finestra di lettura: pattern live-getter
  (p18-ingress-seam.ts: "LIVE policy getter, no per-turn re-injection"; P17-R14/W23:
  concession/revocation honoured at the NEXT evaluation).
- L'audit tecnico NON diventa automaticamente contenuto della timeline personale:
  `AuditStore.tail` (audit.ts:37) è esposto SOLO su superficie distinta/amministrativa;
  nella timeline personale entrano solo eventi già classificati continuity-relevant
  (es. revoca che riguarda l'utente) tramite `eventKind` esplicito.

## 4. Revoca effettiva anche su connessioni già aperte

- Meccanismo esistente da riusare (nessuna nuova implementazione):
  - governed device surface: use-time admission rifiuta un device REVOKED ANCHE da
    connessioni già aperte (p19-continuity.ts chain step 5, ordis-device-surface.ts FROZEN);
  - P19-R07 mid-turn revocation withhold (prudent rule): revoca DURANTE il turn in-flight ⇒
    la risposta è trattenuta secondo la rule prudente (p18-ingress-seam.ts);
  - D-W04-R persisted non-downgrade: una sessione governata resta governata anche se il
    recognition opt-in è OFF (ordis-identity.ts:1213-1285).
- La timeline applica la revoca a DUE livelli: (a) invocabilità del metodo (rifiuto
  esplicito + audit, pattern `sessions.governed_refusal` gateway.ts:3717-3721); (b) visibilità
  dei record (allow list rivalutata a ogni lettura — un record revocato sparisce alla
  lettura successiva anche con socket aperto, perché la read path non tiene stato di
  autorizzazione).
- EFFETTO SULLA SINCRONIZZAZIONE INCREMENTALE (BC02-R1, EVENT-CONTRACT §4.2 reg. 5): un
  cambio del perimetro autorizzato (revoca o nuova concessione) INVALIDA gli high-water dei
  domini di sequenza coinvolti: la sincronizzazione successiva esegue un RIALLINEAMENTO
  ESPPLICITO del perimetro. Un high-water valido sotto il vecchio perimetro NON è una prova
  di completezza sotto il nuovo (record precedentemente esclusi possono diventare visibili
  e viceversa).

## 5. Coordinamento con la draft PR #5 (feat/whatsapp-qr-scoped-access)

- LA timeline NON crea un secondo sistema di autorizzazione: consuma i primitivi FROZEN
  channel-authority (`derivePrincipal` / `conversationScope` / `evaluateChannelAction`,
  via ordis-pairing.ts come usano p18-ingress-seam.ts:14-27) e gli STESSI store di binding
  (`ChannelIdentityBinding`, `PrincipalContextBindingStore`).
- Punto di contatto concordato: la `channelRef` della timeline (§1 EVENT-CONTRACT) è il
  `conversationScopeKey` derivato host-side (ordis-integration.ts `deriveConversationScopeKey`),
  NON un valore del messaggio.
- Se la PR #5 introduce un binding QR-scoped nuovo, la timeline lo consuma come
  `ChannelIdentityBinding` additivo; NESSUNA duplicazione della logica di trust
  (`channelTrustDimensions` resta l'unica evaluator).
- E001 private-only refusal: FROZEN — la specifica NON propone alcun rilassamento.

## 6. Precisione sessione main (requisito: UNA sessione principale PER IDENTITÀ AUTORIZZATA)

Stato attuale verificato read-only:
- `gateway.ts:4378`: `if (!this.sessions.get("main")) this.sessions.create("Ordis","main","core")`
  — la sessione `main` è la sessione core LEGACY dell'installazione (singleton per
  installazione, kind "core"); `sessions.remove` rifiuta l'id "main" (sessions.ts:126-131).
- Percorso governato: `PrincipalContextBindingStore` (ordis-identity.ts:288-330) richiede
  `coreContextSessionId` PER BINDING: "THIS principal's OWN core context session (kind
  'core') — distinct from the identity anchor AND from every other principal's context;
  NEVER a shared cognitive session" (CF-D02, ordis-identity.ts:318-322). La risoluzione
  governance usa `bound.value.coreContextSessionId` (gateway.ts:3780, 3903, 4761).

Decisioni della specifica:
1. **Modello autorizzato**: la sessione personale principale è PER IDENTITÀ AUTORIZZATA
   (per-principal `coreContextSessionId`). UNA unica sessione globale condivisa
   indiscriminatamente tra principal differenti è INCOMPATIBILE e la timeline NON la
   introduce né la proietta come tale.
2. **main globale per installazione**: `main` resta la sessione core dell'installazione
   (uso legacy/non governato); sotto governance NON è la timeline di nessun principal
   specifico: la consultazione timeline risolve SEMPRE dal binding (`coreContextSessionId`),
   mai da "main" per fallback. Un fallback a "main" in presenza di binding risolvibili è
   un DEFECT (witness negativo §8).
3. **Più principal**: ogni principal ha il SUO core context session; le timeline sono
   per-principal; le sessioni legacy condivise restano visibili solo dove la visibilità
   esistente le ammette (nessuna fusione).
4. **Device concorrenti**: lo stato dell'assistente è globale (store persistiti condivisi,
   gateway.ts:4276-4277 "all views the same log"); lo stato di lettura dell'utente e lo
   stato locale dell'interfaccia sono per-device (`DeviceProfiles.lastSeenAt/lastHost`,
   deviceprofiles.ts:19-20); la serializzazione per-sessione (E-RC01 `#serializeSession`,
   gateway.ts:~3740) rende le mutazioni della STESSA sessione mutuamente esclusive tra
   canali (WebUI e channel hook).
   **Distinzione obbligatoria (R06)**: `DeviceProfiles.lastSeenAt` e `lastHost`
   documentano la PRESENZA del dispositivo; NON dimostrano quali eventi siano stati letti.
   La specifica separa esplicitamente sei piani, mai confusi tra loro:
   | Piano | Significato |
   |---|---|
   | Ultima connessione | quando il device si è connesso (`lastSeenAt`/`lastHost`) |
   | Ultima sincronizzazione | quando il device ha completato l'ultima sync (high-water verificato, EVENT-CONTRACT §4.1) |
   | Eventi consegnati | eventi pervenuti al device (trasporto, CF-D04) |
   | Eventi visualizzati | eventi realmente mostrati nell'interfaccia del device |
   | Eventi riconosciuti dall'utente | riconoscimento esplicito dell'utente (se richiesto) |
   | Stato locale della schermata | stato dell'interfaccia del singolo device (isolato per-device) |
   La funzionalità «Mentre eri via» dipende DIRETTAMENTE da questa distinzione: si costruisce
   su consegna/visualizzazione/riconoscimento per-device, MAI sulla sola ultima connessione.
5. **Richieste simultanee correlate**: correlationRef (§1/§6.1 EVENT-CONTRACT) +
   `idempotencyKey`/`contentHash` della delegation admission; il riferimento logico al
   messaggio utente originario della delega è `originalMessageRef` (forma
   `session:<sessionId>#<seq>`, EVENT-CONTRACT §6.1.1) — acquisito all'origine dal runtime
   e preservato attraverso la catena operativa; l'estensione additiva necessaria è
   dichiarata, nessuna modifica ai contratti congelati. L'affermazione "stesso
   contentHash ⇒ stessa admission" È RIMOSSA (contraddizione con il contratto eventi):
   vale la regola normativa a quattro righe di EVENT-CONTRACT §6 — stessa identità +
   stessa chiave + stesso contenuto ⇒ deduplicazione; stessa identità + stessa chiave +
   contenuto diverso ⇒ conflitto esplicito; stessa identità + chiavi diverse + contenuto
   identico ⇒ richieste distinte; principal differenti ⇒ nessuna deduplicazione
   trasversale automatica. La correlazione causale richiesta→delega si acquisisce
   all'origine e si preserva attraverso il riavvio (EVENT-CONTRACT §6.1); se non esiste
   nei dati storici l'evento resta privo di collegamento certo (mai inventata da
   similarità testuale o vicinanza temporale).
6. **Cambio di proprietario**: un principal non più risolvibile ⇒ contesto INACCESSIBILE
   (fail closed, `isPrincipalResolvable`, ordis-identity.ts:296-303); la timeline del
   vecchio proprietario NON viene ri-attaccata al nuovo; la revoca del binding è effettiva
   alla lettura successiva.
7. **Isolamento/cancellazione/revoca**: isolamento per `decideGovernedMemoryVisibility`
   (personal/session concrete only); cancellazione: gli store sorgente restano autorevoli
   (la timeline non cancella; una cancellazione sorgente si riflette al fold successivo);
   revoca: §4.

## 7. Impatto su persistenza / prestazioni / rollback

- Persistenza: NESSUN nuovo store di identità/autorizzazione; la timeline legge i binding
  esistenti. Nessun campo nuovo sui record esistenti.
- Prestazioni: la rivalutazione per-lettura costa una getBinding + una
  decideGovernedMemoryVisibility (pure, in-memory) per finestra — accettabile; NESSUNA
  cache di esiti che sopravviverebbe a una revoca.
- Rollback: seam OFF ⇒ nessun punto di contatto; i surface legacy (chat.history,
  sessions.search/list) restano byte-identici (D-W04-R invariato).

## 8. Testimoni (positivi/negativi — sintesi)

-POSITIVO: (a) principal A e principal B hanno timeline distinte e non cross-lekkabili
  (witness ISO-style: canary di A assente dalla read di B); (b) revoca mid-connection:
  la lettura successiva alla revoca NON mostra il record revocato anche con socket aperto;
  (c) messaggio di terzi: riportato nella timeline del proprietario solo entro la
  visibilità ereditata; la decisione di invio preventivo resta distinta.
-NEGATIVO: (a) recognition governato corrotto ⇒ la TimelineQuery FALLA CLOSED (rifiuto
  esplicito, mai risultati vuoti "silenziosi" che simulano ammissibilità); (b) fallback a "main"
  in presenza di binding risolvibili ⇒ witness che FALLISCE se introdotto; (c) audit tecnico
  non esplicitamente ammesso ⇒ MAI presente nella timeline personale; (d) seam OFF ⇒
  baseline byte-identica (nessun file, nessun read extra); (e) una conversazione di gruppo
  non appare come memoria personale globale di un membro.
- Rework BC01 —POSITIVO: evento autorizzato realmente visibile in timeline; —NEGATIVO:
  evento di altro principal escluso; evento privato di un'altra sessione escluso; evento
  senza attribuzione verificabile escluso (evidenza insufficiente ⇒ esclusione
  prudenziale); revoca successiva alla creazione rispettata alla lettura successiva;
  nessuna esposizione indiretta tramite titolo, snippet, conteggio o riferimento
  (matrice completa in ACCEPTANCE-MATRIX §2.1).
- Rework R06 —POSITIVO: «Mentre eri via» usa consegna/visualizzazione/riconoscimento
  per-device; —NEGATIVO: un device risulta "ha visto X" sulla sola
  lastSeenAt ⇒ witness che FALLISCE.
- Delta R1 —POSITIVO: revoca/concessione che cambia il perimetro ⇒ gli high-water dei
  domini coinvolti sono invalidati e la sincronizzazione esegue riallineamento esplicito
  (EVENT-CONTRACT §4.2 reg. 5); —NEGATIVO: high-water del vecchio perimetro usato come
  prova di completezza sotto il nuovo ⇒ witness che FALLISCE. (Matrice completa:
  ACCEPTANCE-MATRIX §2.2.)
