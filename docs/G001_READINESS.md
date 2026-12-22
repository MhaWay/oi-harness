# G-001 — Certificazione di readiness (G-R09)

Stato: bozza viva, aggiornata a ogni consegna. Criterio di stop del programma:
conferma esterna totale di completamento; nessun cutover di produzione senza
autorizzazione esplicita.

## 1. Componenti accettate e congelate

- G-R07: ACCEPTED / FROZEN (tutte le componenti: validazione input,
  backup/restore con proprietà shared-lock, quarantine per identità,
  deployment/rollback, runner/CI, crash recovery, model switching, benchmark
  sintetico). Nessun rework senza regressione concreta.
- G-R08-P01: CLI interoperabilità accettata; integrazione harness completata
  con G-R08-P03 (bridge di esecuzione).
- G-R08-P02: matrice campagna reale preparata (2 modelli × 3 modalità × 69
  scenario = 414 esecuzioni); esecuzione Spark `pending`.

## 2. Catena evidenze

- Baseline → HEAD: catena di commit su `feat/oi-b001-durable-foundation`,
  verificata a ogni consegna con `git ls-remote`.
- CI locale seriale e concorrente: manifest `scripts/g001-test-manifest.json`
  (166 suite, 165 nella selezione default; `live` opt-in), runner
  `scripts/test-runner.mjs`, script `scripts/g001-ci.sh`.
- Drill ARM64 reale: `docs/G001_DRILL_ARM64.md` (immagine
  `node:24.23.0-alpine`, rollback indotto osservato).
- Tool-Eval Bench 3.2: `docs/G001_TOOL_EVAL.md` — probe, dry-run 69 scenario,
  matrice campagna, bridge di esecuzione P03 (scenario originale TC-01 through
  RAW/LEGACY/OI con scoring originale).
- Witness bridge P03 (HEAD `d0009ac`): 4/4 passed, incluso il witness guasto
  (provider irraggiungibile → 502 `relay_error`, trace `transport_error`);
  CI seriale completa 165/165 al medesimo HEAD (`/tmp/g001-r43-ci.log`).
- Witness mirati D-W04/D-N12/API scoped (HEAD `d528367`): 34/34 passed su
  `ords-d04-non-downgrade`, `ords-d04-scoped-surface`,
  `ordis-d-w03w04w07-integrated`, `ords-d04r-session-isolation`,
  `f001-governed-ingress` (`/tmp/g001-r41-dw04-witness.log`).
- CI seriale HEAD `d528367`: 165/165 (`/tmp/g001-r40-ci.log`); bundle evidenza
  P03 con witness trace originale: `/tmp/g001-p03-evidence/report.json`.

## 3. Doppi dichiarati

- Provider HTTP, tokenizer e device sono doppi di trasporto controllati;
  nessun modello reale o servizio di piattaforma è stato chiamato per le
  evidenze locali.
- Lo scoring, la definizione degli scenario e l'orchestrazione del bridge P03
  sono quelli originali di Tool-Eval Bench 3.2, eseguiti dalla loro CLI.
- Nessuna evidenza di successo è fabbricata; ogni esito deriva da richieste,
  effetti e report reali del banco di test.

## 4. Elementi aperti (non blocchi di sviluppo)

1. Campagna reale completa: richiede endpoint e credential autorizzati e
   autorizzazione esplicita per i servizi Spark. Pilota ridotto eseguibile con
   provider controllato; campaign matrix già generata (`pending`).
2. G-R09: questa certificazione resta bozza fino alla conferma esterna.
3. G-R10 cutover di produzione: BLOCKED senza autorizzazione esplicita.

## 5. Criteri di completamento

- Conferma esterna totale (unico criterio di stop del programma).
- Verifica suite completa verde (seriale + concorrente) a ogni consegna.
- Push + `ls-remote` verificati a ogni consegna.
