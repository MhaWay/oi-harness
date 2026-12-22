# G-001 BASELINE MANIFEST

## Riferimenti
- Code HEAD al momento della revisione D: `b82bfc1` (follow-up documentali successivi non cambiano il codice).
- Base F001 accettata: `7cc841c`.
- Catena dei work package: `30607cd` (G-R07-A), `dc4e5e9` + `5f1ad12` (G-R07-B/C), `f384dc9` (G-R07-E), `d014bf1` (G-R07-F), `ddb2c92` (igiene dei riferimenti), `b82bfc1` (G-R07-D).

## Manifest e copertura
- Manifest totale: 159 suite, di cui 158 nella selection seriale default; `live-smoke` è escluso e richiede opt-in esplicito.
- Categorie: unit 83, integration 65, fault 6, E2E 3, benchmark 1, live 1.
- `g001-provider-benchmark.test.ts`: regressioni provider e input validation, categoria integration.
- `g001-performance-benchmark.test.ts`: benchmark RAW/LEGACY/OI, categoria separata benchmark.
- `g001-governed-central-witness.test.ts` e `g001-e2e-crash-recovery.test.ts`: witness governato e crash/recovery.
- `g001-backup-safety.test.ts` e `g001-deploy-rollback.test.ts`: drill backup/restore e deployment rollback.

## Evidenze finales
- Provider regression suite: 6/6 Passed; input validation: 3/3 Passed; benchmark RAW/LEGACY/OI: 1/1 Passed.
- Witness governato e crash/recovery: 2/2 Passed nel test congiunto.
- Backup/restore/deployment/integration: 15/15 Passed; drill di rollback isolato: exit 0.
- CI seriale completa: 158/158 Passed; CI concorrente (`OH_G001_CONCURRENCY=2`): 158/158 Passed.
- Ripetizioni dei flake precedenti: 20/20 run, 4 suite per run, 80/80 suite executions Passed.
- Report seriali: `/tmp/g001-pnpm-full/run-b2vIIK/report.json`; report concorrenti: `/tmp/g001-ci-unit/run-BTreqq/report.json`, `/tmp/g001-ci-integration/run-qroP7L/report.json`, `/tmp/g001-ci-fault/run-KtHEeP/report.json`, `/tmp/g001-ci-benchmark/run-W9Ma33/report.json`, `/tmp/g001-ci-e2e/run-kfyLCw/report.json`.

## Anomalie residue e limiti
- `live-smoke` non è incluso nella CI default: la validazione su piattaforma reale resta `NOT_PERFORMED`.
- Le anomalie Windows storicamente documentate (atomicWrite, process `/bin/sh`, instance PID 1, voice path) restano classificate come piattaforma/test portability o candidate defecti da verificare separatamente; la baseline Linux è verde, ma questo non certifica Windows.
- `.github/workflows/g001-ci.yml` non è stato pubblicato perché lo scope OAuth `workflow` è assente; la CI locale versionata `scripts/g001-ci.sh` è la evidenciaUsed in questa fase.
- Le directory `node_modules` non tracciate sono preesistenti e non fanno parte dei commit.

## Prossimi gate
G-R08: validazione piattaforme reali con prerequisiti e autorizzazioni. G-R09: readiness certification pending. G-R10: production cutover BLOCKED.
