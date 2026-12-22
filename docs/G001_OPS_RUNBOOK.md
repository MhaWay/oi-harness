# G-001 OPS — backup/restore e deployment rollback (G-R07-B/C)

Stato: implementazione di hardening per drill isolati. **Non è un'autorizzazione al production cutover** e non è stata eseguita alcuna installazione operativa di Manu. Non sono state eseguite deploy Docker reali né health check su istanze reali.

## Backup e restore

`packages/gateway/src/backup.ts` conserva le primitive ZIP esistenti e aggiunge validazione conservativa:

- controllo di EOCD/central directory, local header, dimensione compressa/decompressa, CRC, duplicati, percorsi assoluti, `..`, backslash, symlink e ZIP64/cripto non supportati;
- validazione dell'intero archivio **prima** di qualsiasi scrittura;
- `dry-run` in sola lettura: nessun directory, file, tombstone o callback di riconciliazione esterno viene creato/eseguito;
- restore reale solo senza istanze live nel registry (i record illeggibili sono fail-closed); il dry-run è consentito anche con registry live perché non muta nulla;
- scrittura atomica per file e rollback dei file toccati in caso di errore;
- i backup escludono `backups/` e `instances/`; i paths riservati negli archivi externali sono rifiutati;
- `restoreBackupIsolated` consente una directory di staging separata, leggendo lo stato di sicurezza dalla data dir sorgente senza modificarla.

Lo stato corrente ha priorità sui dati più vecchi. I pairing revocati mantengono `revokedAt` e perdono il secret; i grant con revoca persistente/tombstone o evento `grants.revoke` non vengono resuscitati. Il file `grants/revocations.json` è un tombstone additivo letto dal restore, non un secondo IAM. Gli store `auth` e `audit` correnti non vengono sovrascritti da copie più vecchie.

Gli store di effetti/delivery possono rappresentare effetti già avvenuti dopo lo snapshot. Se sia l'archivio sia la destinazione contengono tale stato, il restore richiede un callback host esplicito `reconcileExternalEffects(report)` che restituisca `{ reconciled: true, evidence: "…" }` (o `evidenceRef`) dopo aver verificato prove esterne; il valore booleano `true` è rifiutato. In assenza il restore è rifiutato: nessun replay cieco o successo sintetico.

Esempi di drill (sempre directory temporanee):

```bash
node --experimental-strip-types --no-warnings --test \
  packages/gateway/test/backup.test.ts \
  packages/gateway/test/g001-backup-safety.test.ts
```

## Deployment a release

`scripts/deploy.sh` usa:

- `releases/<release-id>` per ogni installazione;
- symlink `current` e `previous`; la release precedente non viene eliminata;
- `current` viene attivato solo dopo preparazione e verifica dei prerequisiti;
- health check dopo l'attivazione; in caso di fallimento si tenta il rollback alla release precedente e si verifica anche il suo health check;
- dati persistenti separati da `OH_DATA_HOME`/`OH_DATA_DIR`, mai dentro la release;
- default `dry-run` senza mutazioni e guardia `OH_ALLOW_REAL_DEPLOY=1` per un apply reale.

Variabili operative: `OH_INSTALL_ROOT`, `OH_RELEASES_DIR`, `OH_CURRENT`, `OH_PREVIOUS`, `OH_DATA_HOME`, `OH_DATA_DIR`, `OH_CONTAINER`, `OH_PORT`, `OH_HEALTH_URL`.

### Drill isolato (nessun Docker)

```bash
bash scripts/g001-deploy-drill.sh
```

Lo script usa `OH_SIMULATE=1` e directory temporanee, esegue deploy simulati, rollback esplicito e rollback dopo health check indotto; verifica che le release fallite siano conservate e che `current` torni alla release precedente.

Test:

```bash
node --experimental-strip-types --no-warnings --test \
  packages/gateway/test/g001-deploy-rollback.test.ts
```

## Limiti dichiarati

- ZIP64, archiviazioni crittografate e symlink non sono accettati: sono rifiutati piuttosto che ignorati.
- La riconciliazione degli effetti esterni richiede prove host reali; il callback non viene eseguito nel dry-run.
- Il restore reale richiede gateway fermato e riavvio successivo per ricaricare gli store.
- Non sono validati Docker, reti reali, provider, dispositivi o piattaforme: G-AC-06 resta `NOT_PERFORMED`; production cutover resta bloccato fino a gate separato.


## G-R07-B2/C2 — finding REV-G-001-03

- La matrice degli effetti esterni distingue `clear` (entrambi assenti e scansione verificata), `preserve-and-reconcile`, `quarantine-or-reconcile` e `reconcile`; unreadable state è un refusal. Gli override `requireOffline:false`/`allowLive:true` sono vietati.
- `restore.lock` esclude writer/restore concorrenti e viene ricontrollato durante le scrittura; lo staging deve esistere, essere vuoto e separato dalla sorgente.
- `deploy.sh` usa un rollback comune per start failure e health failure, un pending marker con recovery al successivo apply e mount runtime read-only limitati invece di `-v /:/host` con chroot.
- Verifiche: backup safety 8/8, deploy rollback 5/5, regressione congiunta 17/17, drill isolato exit 0. Nessun deploy reale.


## G-R07-B3/C3 — ownership, authority quarantine e release

- `restore.lock` è condiviso da `backup.ts`, `gateway.ts` e `instances.ts`: l'avvio del gateway è rifiutato finché il lock è presente; `recoverRestoreLock` è l'unica recovery esplicita per lock stale morto.
- Witness OW-01..OW-05: 5/5 Passed, inclusi due processi reali e avvio simultaneo con un solo proprietario.
- Le autorità archiviate senza stato corrente sono in quarantena e richiedono `reconcileAuthorities` con evidence; secret, binding e pairing non sono riattivati automaticamente. Sessioni, memoria e storico si recuperano indipendentemente.
- `g001-authority-quarantine.test.ts`: 1/1 Passed; `g001-restore-ownership.test.ts`: 5/5 Passed; `g001-deploy-rollback.test.ts`: 6/6 Passed, incluso il primo install fallito senza release precedente.
- La release usa dipendenze frozen installate e verificate, Node >=23.6 e immagine `node:24.23.0-alpine` senza mount dell'host root. Docker reale e compatibilità ARM64 restano `NOT_PERFORMED` in questa fase.


## G-R07-B4/E4 — atomic ownership and interrupted restore recovery

- `restore.lock` è un mutex atomico condiviso: `InstanceRegistry.start` lo acquisisce prima dei componenti scrivibili e `Gateway.start` lo acquisisce prima di `agents.load`/`plugins.setupAll`; non esiste recovery implicita dei lock stale.
- OW-06..OW-09: 4/4 Passed, con avvio simultaneo gateway/restore, crash reale durante `atomicWrite`, refusal del secondo restore e recovery esplicita con rollback del journal `restore-recovery.json`.
- La quarantena delle autorità è Applicata per singola identità anche con store corrente incompleto: le identità solo archivio non entrano in stato attivo; i code revocati sono scartati senza blocco, quelli non verificati restano in quarantena.
- E4: CR-01 prova che admission non equivale a lancio; CR-02/CR-03 verificano `MISSION_OPENED` con `running:false`, cioè intervento richiesto e non resume automatico.


## G-R07-B5/C4/G-R08-OPS — shutdown, incomplete recovery e drill reale

- `Gateway.stop` mantiene il mutex condiviso attraverso teardown dei plugin, chiusura dei device effect e server; il rilascio avviene solo dopo quiescenza. OW-10..OW-13: 4/4 Passed, inclusi shutdown non quiescente, teardown attivo, retry quiescente e startup fallito.
- `restoreBackup` non rilascia il mutex se il rollback è incompleto: lock e `restore-recovery.json` restano disponibili per recovery esplicita. Il fault injection B5.2 verifica main-write failure + rollback failure e successivo rollback delle origini.
- `deploy.sh` supporta attempt/URL separati per health check della nuova release e del rollback. Drill Docker ARM64 reale isolato: prima release `DEPLOY-OK`, health failure indotta, `DEPLOY-ROLLED-BACK`, health check finale `{"ok":true}`. Nessun servizio di Manu è stato toccato.

## G-R07-B6/E6 — presence shutdown e recovery policy

- `presence.stopQuiescent()` con `ok:false` o eccezione imposta `ordisDrainCeded=false`: il mutex condiviso non viene rilasciato. Anche un errore di chiusura del device-effect journal blocca il rilascio.
- OW-14..OW-17: 4/4 Passed, con presence ok:false, presence exception, retry quiescente e late bind failure.
- E5: CR-01 include reference `ACCEPTED_NOT_STARTED` e zero richieste minion; CR-02/CR-03 akzeptano la refusal specifica `RC-2 reconciliation required` come policy di recovery.

## G-R07-B7 — durability close failure e startup cleanup

- `DeviceEffectDurabilitySeam.closeFailed` registrates l'errore di chiusura e `#ensureJournal` refused la riapertura: il writer resta disabilitato fino a recovery esplicita. B7.1 verifica che un secondo gate sia refuse.
- Startup failure esegue teardown dei plugin, stop di scheduler/timer e chiusura durability prima del rilascio dell'ownership. OW-17 verifica setup → teardown e assenza del lock.
