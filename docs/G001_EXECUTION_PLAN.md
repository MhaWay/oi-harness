# G-001 EXECUTION PLAN

## Stato delle fasi
| Fase | Stato |
|---|---|
| G-R01 contratto V02 | Completato |
| G-R02 baseline manifest | Completato |
| G-R03 runner deterministico | Completato |
| G-R04 diagnosi baseline | Completato |
| G-R05 witness governato | Completato |
| G-R06 benchmark RAW/LEGACY/OI | Completato |
| G-R07-A input validation | Completato e pubblicato (`30607cd`) |
| G-R07-B/C backup/deploy rollback | Completato e pubblicato (`dc4e5e9`, `5f1ad12`) |
| G-R07-E witness crash/recovery | Completato e pubblicato (`f384dc9`) |
| G-R07-F benchmark a tre percorsi | Completato e pubblicato (`d014bf1`) |
| G-R07-D runner e CI | Completato e pubblicato (`b82bfc1`) |
| G-R08 validazione piattaforme reali | Prerequisiti e autorizzazioni required |
| G-R09 readiness certification | Pending |
| G-R10 production cutover | BLOCKED |

## Evidenze di hardening
- Input validation: refusal strutturati, nessun dispatch per argomenti invalidi; regressioni provider 6/6 e input validation 3/3.
- Backup/restore: dry-run senza mutazioni, validazione archivio, restore offline/staging e drill positivo/negativo.
- Deployment: staging, health check, conservazione release precedente e rollback dopo health check indotto.
- Runner: classification automatica, report isolati per esecuzione, serializzazione delle porte fisse e categoria benchmark separata.
- Witness: crash reale del processo di test, recovery, seconda principal, effetto durevole, notifica scoped e conteggio duplicazioni.
- Benchmark: metriche osservate dalle tracce; recovery `NOT_MEASURED` senza scenario di recovery iniettato.

## Prossimi passi autorizzati
1. G-R08: validazione reale di provider, node/dispositivo Android e Telegram con credential reali; WhatsApp solo dopo prerequisiti Cloud API ufficiali.
2. G-R09: readiness certification separata per profilo di capacità, con commit/config/ambiente/prove/limitazioni.
3. G-R10: production cutover solo dopo autorizzazione separata esplicita. Nessun hardening produttivo oltre G-R07-A/B/C è stato eseguito.

## Consegna richiesta
Report consolidato con evidenze riproducibili, elenco delle anomalie residue con classificazione motivata e proposta di hardening ordinata per priorità. Readiness certification e cutover authorization restano decisioni separate.
