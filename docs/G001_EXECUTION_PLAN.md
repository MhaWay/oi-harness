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
| G-R07-B2/C2 restore/deployment finding | Completato e pubblicato (`834324d`) |
| G-R07-E2 crash matrix | Completato e pubblicato (`6524152`) |
| G-R07-F2 measurement validity | Completato e pubblicato (`e6a32f2`) |
| G-R07-B3 ownership/quarantine | Completato e pubblicato (`d8b3cac`) |
| G-R07-C3 self-contained deployment | Completato e pubblicato (`b50ddc7`) |
| G-R07-E3 crash integration | Completato e pubblicato (`bb0ea7d`) |
| G-R07-F3 model switch/fixtures | Completato e pubblicato (`bc84b24`) |
| G-R07-B4 atomic ownership | Completato e pubblicato (`40648c9`) |
| G-R07-E4 recovery decisions | Completato e pubblicato (`4e9619c`) |
| G-R07-F4 normalized execution | Completato e pubblicato (`e57e0af`) |
| Fix duplicate gateway lock listing | Completato e pubblicato (`00e9e93`) |
| G-R07-B5 shutdown/incomplete recovery | Completato e pubblicato (`9cbc714`) |
| G-R07-C4 healthcheck/rollback controls | Completato e pubblicato (`3e2397f`) |
| G-R07-E5 unauthorized resume refusal | Completato e pubblicato (`724a670`) |
| D-W08-R quiescent retry | Completato e pubblicato (`dcb76ac`) |
| G-R07-B6 presence shutdown | Completato e pubblicato (`36386d4`) |
| G-R07-B7 durability/startup cleanup | Completato e pubblicato (`f5d3f90`) |
| E8 exact RC-2 refusal | Completato e pubblicato (`dd2975d`) |
| Tool-Eval 3.2 probe/dry-run | Completato e pubblicato (`5152465`) |
| Tool-Eval real campaign matrix | Completato e pubblicato (`37e334e`) |
| G-R08 validazione piattaforme reali | Prerequisiti e autorizzazioni required |
| G-R09 readiness certification | Pending |
| G-R10 production cutover | BLOCKED |

## Evidenze di hardening
- Input validation: refusal strutturati, nessun dispatch per argomenti invalidi; regressioni provider 6/6 e input validation 3/3.
- Backup/restore: dry-run senza mutazioni, validazione archivio, restore offline/staging e drill positivo/negativo.
- Deployment: staging, health check, conservazione release precedente e rollback dopo health check indotto.
- Runner: classification automatica, report isolati per esecuzione, serializzazione delle porte fisse e categoria benchmark separata.
- Witness: crash reale del processo di test, recovery, seconda principal, effetto durevole, notifica scoped e conteggio duplicazioni.
- Benchmark: metriche separate per usage/payload/overhead; recovery controllato `OBSERVED`; generation e restart con missione aperta restent `NOT_MEASURED`.
- CI finale seriale e concorrente: 164/164 Passed in entrambe; E8: RC-2 exclusively; Tool-Eval 3.2 probe e dry-run di 69 scenario verificati; matrice reale Qwen4 35B/NemoChonk Nano preparata con Spark authorization pending.

## Prossimi passi autorizzati
1. G-R08: validazione reale di provider, node/dispositivo Android e Telegram con credential reali; WhatsApp solo dopo prerequisiti Cloud API ufficiali.
2. G-R09: readiness certification separata per profilo di capacità, con commit/config/ambiente/prove/limitazioni.
3. G-R10: production cutover solo dopo autorizzazione separata esplicita. Nessun production cutover: hardening limitato ai work package autorizzati G-R07-A..F e B2/C2/E2/F2.

## Consegna richiesta
Report consolidato con evidenze riproducibili, elenco delle anomalie residue con classificazione motivata e proposta di hardening ordinata per priorità. Readiness certification e cutover authorization restano decisioni separate.
