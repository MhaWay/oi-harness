# G-001 EXECUTION PLAN

Direttiva REV-G-001-01: procedere autonomamente da G-R01 a G-R06, parallelizzando le attività indipendenti. G-R07 richiede review separata; G-R08 richiede prerequisiti e autorizzazioni; G-R09 è pending; G-R10 è blocked.

| Fase | Attività | Stato |
|---|---|---|
| G-R01 | Consolidamento contratto V02 | Autorizzata |
| G-R02 | Inventario e manifest baseline | Autorizzata |
| G-R03 | Runner deterministico e CI locale | Autorizzata |
| G-R04 | Diagnosi anomalie ed evidenze riproducibili | Autorizzata |
| G-R05 | Witness integrato governed con trasporti simulati | Autorizzata |
| G-R06 | Benchmark RAW vs OI | Autorizzata |
| G-R07 | Hardening produttivo mirato | Review separata |
| G-R08 | Validazione piattaforme reali | Prerequisiti e autorizzazioni |
| G-R09 | Readiness certification | Pending |
| G-R10 | Production cutover | Blocked |

## Priorità operative
1. G-OPS: backup/restore, dry-run senza modifiche, validazione archivio, rollback, protezione dati sensibili e prevenzione della riattivazione di autorizzazioni revocate.
2. Runner deterministico: manifest, separation unit/integration/fault/live/E2E, timeout, isolation temp dirs, dynamic ports e report riproducibili.
3. Provider independence: matrice degradation e benchmark RAW vs OI con metriche complete.
4. Validazione reale: provider LLM, node/dispositivo Android, Telegram con credential reali; WhatsApp solo dopo prerequisiti Cloud API ufficiali.
5. Uso quotidiano: slice legacy stabilizzata, documentazione, deploy/rollback e hardening TLS/auth.

## Consegna richiesta
Report consolidato con evidenze riproducibili, elenco dei production defects confermati e proposta di hardening ordinata per priorità. Readiness certification e cutover authorization restano decisioni separate; nessuna delle prime due implica la successiva.

## Defecti confermati per G-R07
- `g001-provider-benchmark.test.ts` tests 2 e 3: `rawArgs` malformati e argomenti incompatibili raggiungono `callDevice` invece di essere rifiutati prima del dispatch. È un difetto di validazione del prodotto da valutare con una review separata; nessun production source è stato modificato in G-R05/G-R06.
