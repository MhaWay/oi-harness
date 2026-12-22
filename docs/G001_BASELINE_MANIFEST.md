# G-001 BASELINE MANIFEST

## Riferimenti
- Code HEAD al momento della revisione E8/campagna Tool-Eval: `37e334e` (follow-up documentali successivi non cambiano il codice).
- Base F001 accettata: `7cc841c`.
- Catena dei work package: `30607cd` (G-R07-A), `dc4e5e9` + `5f1ad12` (G-R07-B/C), `f384dc9` (G-R07-E), `d014bf1` (G-R07-F), `ddb2c92` (igiene dei riferimenti), `b82bfc1` (G-R07-D), `834324d` (G-R07-B2/C2), `6524152` (G-R07-E2), `e6a32f2` (G-R07-F2), `d8b3cac` (G-R07-B3), `b50ddc7` (G-R07-C3), `bb0ea7d` (G-R07-E3), `bc84b24` (G-R07-F3), `617333e` (registrazione witness), `40648c9` (G-R07-B4), `4e9619c` (G-R07-E4), `e57e0af` (G-R07-F4), `00e9e93` (fix listing), `9cbc714` (G-R07-B5), `3e2397f` (G-R07-C4), `724a670` (G-R07-E5), `dcb76ac` (D-W08-R retry), `36386d4` (G-R07-B6), `f5d3f90` (G-R07-B7), `dd2975d` (E8 exact RC-2), `5152465` (Tool-Eval probe), `37e334e` (campaign matrix).

## Manifest e copertura
- Manifest totale: 165 suite, di cui 164 nella selection seriale default; `live-smoke` è escluso e richiede opt-in esplicito.
- Categorie: unit 83, integration 66, fault 6, E2E 7, benchmark 2, live 1.
- `g001-provider-benchmark.test.ts`: regressioni provider e input validation, categoria integration.
- `g001-performance-benchmark.test.ts`: benchmark RAW/LEGACY/OI, categoria separata benchmark.
- `g001-governed-central-witness.test.ts` e `g001-e2e-crash-recovery.test.ts`: witness governato e crash/recovery.
- `g001-backup-safety.test.ts` e `g001-deploy-rollback.test.ts`: drill backup/restore e deployment rollback.
- `g001-crash-matrix.test.ts`: CR-01..CR-05, categoria E2E.
- `g001-authority-quarantine.test.ts`, `g001-restore-ownership.test.ts`, `g001-crash-integration.test.ts`, `g001-model-switch.test.ts` e `g001-generation-execution.test.ts`: witness B3/E3/F3/F4.

## Evidenze finales
- Provider regression suite: 6/6 Passed; input validation: 3/3 Passed; benchmark RAW/LEGACY/OI: 5/5 Passed; crash matrix: 5/5 Passed; crash integration: 5/5 Passed; model switch: 1/1 Passed; normalized execution: 1/1 Passed.
- Witness governato e crash/recovery: 2/2 Passed nel test congiunto.
- Backup safety: 8/8; deploy rollback: 6/6; targeting congiunto B4/E4/F4: 40/40 Passed; drill isolato: exit 0.
- CI seriale completa: 164/164 Passed; CI concorrente (`OH_G001_CONCURRENCY=2`): 164/164 Passed.
- B5: OW-10..OW-13 4/4 Passed; B5.2 fault injection con main-write + rollback failure e recovery esplicita.
- B6: OW-14..OW-17 4/4 Passed, con presence ok:false, presence exception, retry quiescente e late bind failure.
- B7: close failure del journal disabilita il writer; startup failure esegue teardown dei plugin e cleanup dei timer.
- Offline Tool-Eval Bench 3.2: comando `pnpm tool-eval` verificato per qwen4 e nemoChonkNano, con adapter RAW/LEGACY/OI e metriche complete.
- E8: CR-02/03 richiedono esclusivamente `RC-2 reconciliation required`; resumeEpoch e dispatch restano invariati.
- Tool-Eval 3.2: probe reale `status: ok` con `arguments_intact: true`; dry-run reale di 69 scenario senza inference reali.
- G-R08-OPS: drill Docker ARM64 isolato con `DEPLOY-ROLLED-BACK` e health check finale `{"ok":true}`.
- Ripetizioni dei flake precedenti: 20/20 run, 4 suite per run, 80/80 suite executions Passed.
- Report seriali: `/tmp/g001-final-campaign-serial/run-QsxWmv/report.json`; report concorrenti: `/tmp/g001-ci-unit/run-iBP42o/report.json`, `/tmp/g001-ci-integration/run-WDUPjM/report.json`, `/tmp/g001-ci-fault/run-TrGVhk/report.json`, `/tmp/g001-ci-benchmark/run-FjCpuC/report.json`, `/tmp/g001-ci-e2e/run-ZDvhxH/report.json`.

## Anomalie residue e limiti
- `live-smoke` non è incluso nella CI default: la validazione su piattaforma reale resta `NOT_PERFORMED`.
- Le anomalie Windows storicamente documentate (atomicWrite, process `/bin/sh`, instance PID 1, voice path) restano classificate come piattaforma/test portability o candidate defecti da verificare separatamente; la baseline Linux è verde, ma questo non certifica Windows.
- `.github/workflows/g001-ci.yml` non è stato pubblicato perché lo scope OAuth `workflow` è assente; la CI locale versionata `scripts/g001-ci.sh` è la evidenciaUsed in questa fase.
- Le directory `node_modules` non tracciate sono preesistenti e non fanno parte dei commit.
- Benchmark: la comparazione normalizzata è esplicita; le richieste native restano distinte. Docker reale e compatibilità ARM64 restano `NOT_PERFORMED`.

## Prossimi gate
G-R08: validazione piattaforme reali con prerequisiti e autorizzazioni. G-R09: readiness certification pending. G-R10: production cutover BLOCKED.
