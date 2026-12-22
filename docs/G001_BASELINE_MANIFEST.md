# G-001 BASELINE MANIFEST

HEAD locale/remota: `73e5ef1ffd63cd2f1ea117d6501ca22c6bd58c67` (dopo `e8f3a93` e `73e5ef1`; predecessor `c86c990`).
Base accettata F001: `7cc841c`; il delta è limitato a `packages/core/test/mission-journal.test.ts` (fixture dead-PID).

## Evidenza locale registrata
- Suite seriale: core 114/114, gateway-1 351/351, gateway-2 820/820; totale 1285/1285, zero fallimenti.
- Witness F001/D-W08 targeted: 54/54; D-W04 targeted: 19/19.
- Esclusioni storicamente documentate per hang: `gateway.test.ts`, `authz.test.ts`, `device-profiles.test.ts`, `live-smoke.test.ts`; da riverificare standalone prima di usare il manifest come evidenza definitiva.

## Runner e anomalie
`package.json` contiene solo lo script test generico con `--test-force-exit`; non esiste un manifest esplicito delle esclusioni né una CI versionata a HEAD. `live-smoke.test.ts` è incluso e non è offline. Le anomalie atomicWrite, process, instance registry e voice, insieme a E-BC01 fixed-port flake, restano UNCLASSIFIED finché la causa non è dimostrata. La loro preesistenza nella baseline non esclude un difetto del prodotto.

## Stato prodotto
Implementato/integrato: gateway, CLI, WebUI/mobile, sessioni, memoria, pairing, grants, scheduler, minion, chat, B-003, Presence/Ordis/devices governed, Telegram, WhatsApp e companion Android.
Validato da witness nel tree: B-003, C, D real-runtime e D-W08-R, Telegram E-W07, WhatsApp cross-channel, F001 independent validation e fault injection.
Sperimentale/incompleto: tranche advanced opt-in; Telegram Bot API reale non validato; WhatsApp Cloud API senza prerequisiti; Android real device/emulator e funzionalità native incomplete; minion legacy distinto; provider/voice real end-to-end non validati; WebUI/PWA/browser E2E e test di rete reale mancanti; documenti di stato disallineati.
Real platform validation: NOT_PERFORMED. Nessun credential reale o dispositivo reale è disponibile in questo ambiente.

## Inventario dei file di lavoro
Documenti G-001: `docs/G001_CONTRACT_V02.md`, `docs/G001_BASELINE_MANIFEST.md`, `docs/G001_EXECUTION_PLAN.md`.
Runner: script e workflow da creare/validare senza modificare test esistenti o production source.
Witness/benchmark: nuovi file `g001-witness-*` e `g001-benchmark-*` più eventuale modulo in `packages/gateway/src/core/benchmark/`.

## Runner versionato e verifica
- `scripts/test-runner.mjs`: default 151 suite; `--include-live` 152 suite; live senza flag → exit 2.
- Smoke `core-jsonfile`: Passed, report JSON valido.
- Baseline con `--concurrency 2`: 150/151; `ordis-d-realwitness` fallito per `EADDRINUSE 127.0.0.1:19628`; standalone: 21/21 Passed.
- Baseline seriale predefinita (`concurrency=1`): **151/151 Passed, exit 0**; report `/tmp/g001-full-serial/report.json`.
- CI ` .github/workflows/g001-ci.yml`: job unit/integration/fault/E2E; live-smoke solo manual dispatch con `run_live`.
- `g001-governed-central-witness.test.ts` è incluso nella categoria integration del manifest; `g001-provider-benchmark.test.ts` è eseguito localmente ma excluded dal CI default pending G-R07 per i due defecti di validazione documentati.
