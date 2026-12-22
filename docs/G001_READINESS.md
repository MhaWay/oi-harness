# G-001 — Certificazione di readiness (G-R09)

Stato: bozza viva, aggiornata a ogni consegna. Criterio di stop del programma:
conferma esterna totale di completamento; nessun cutover di produzione senza
autorizzazione esplicita.

## 1. Componenti accettate e congelate

- G-R07: ACCEPTED / FROZEN (tutte le componenti: validazione input,
  backup/restore con proprietà shared-lock, quarantine per identità,
  deployment/rollback, runner/CI, crash recovery, model switching, benchmark
  sintetico). Nessun rework senza regressione concreta.
- G-R08-P01..P03: CLI interoperabilità e bridge di esecuzione accettati;
  scenario originale TC-01 attraversa RAW/LEGACY/OI con scoring originale.
- G-R08-P04: integrazione controllata ChatRuntime ACCETTATA
  (P04_CONTROLLED_INTEGRATION_ACCEPTED): il task originale attraversa
  ChatRuntime.chat(), il percorso produttivo di validazione e l'handler
  originale del benchmark; witness W08–W11 accettati.
- G-R08-P05: preparazione campagna offline ACCETTATA
  (OFFLINE_PLANNING_ACCEPTED): piano pilot/full, selezione dei dieci scenari
  confermata, dry-run senza inferenza.
- G-R08-P06: live wiring ACCETTATO (LIVE_WIRING_ACCEPTED): provider
  controlled/live, endpoint esterno isolato, resume atomico per
  configurazione.
- G-R08-P07/P08: integrità campagna ACCETTATA (P08_ACCEPTED —
  READY_FOR_AUTHORIZED_PILOT): identità derivata dal piano effettivamente
  costruito, aggregazione limitata al campione, preflight obbligatorio per
  il provider live, autenticazione coerente upstream, credenziali fuori da
  report/stato/argv, parità di generazione normalizzata (temperature 0,
  top_p 1, seed 20260320, max output 2048), telemetria distinta per
  first-byte/first-content/first-tool-call, TTFT non-streaming escluso dai
  confronti. Nessun ulteriore ciclo di hardening richiesto prima del pilot.
- Architettura A–F: FROZEN. Hardening G-R07: FROZEN. Deployment ARM64
  isolato: PASSED_REPORTED.

## 2. Catena evidenze

- Baseline → HEAD: catena di commit su `feat/oi-b001-durable-foundation`,
  verificata a ogni consegna con `git ls-remote` (HEAD corrente `dccda4d`).
- CI locale seriale: manifest `scripts/g001-test-manifest.json` (168 suite
  nella selezione corrente), runner `scripts/test-runner.mjs`, script
  `scripts/g001-ci.sh`; ultima esecuzione seriale 168/168 verde.
- Witness benchmark: `g001-p03-bridge` 19/19 (inclusi W08–W11 ChatRuntime e
  P04-R2), `g001-p05-campaign` 3/3, `g001-p06-live` 4/4,
  `g001-p07-preflight` 7/7 (identità/pianificazione, isolamento modelli,
  preflight negativo, parità normalizzata, endpoint autenticato, witness
  BC01 TC-01→pilot→full→TC-01).
- Drill ARM64 reale: `docs/G001_DRILL_ARM64.md` (immagine
  `node:24.23.0-alpine`, rollback indotto osservato).
- Tool-Eval Bench 3.2: `docs/G001_TOOL_EVAL.md` — probe, dry-run, matrice
  campagna, bridge P03, integrazione ChatRuntime P04, runner campagna P05,
  live wiring P06, correzioni integrità P07/P08, precisazioni operative.
- Witness mirati D-W04/D-N12/API scoped (HEAD `d528367`): 34/34 passed su
  `ords-d04-non-downgrade`, `ords-d04-scoped-surface`,
  `ordis-d-w03w04w07-integrated`, `ords-d04r-session-isolation`,
  `f001-governed-ingress`.

## 3. Doppi dichiarati

- Provider HTTP/scripted, tokenizer e device sono doppi di trasporto
  controllati; l'endpoint stub isolato e il gateway normalizzato sono
  strumenti di bench dichiarati; nessun modello reale o servizio di
  piattaforma è stato chiamato per le evidenze locali.
- Lo scoring, la definizione degli scenari e l'orchestrazione sono quelli
  originali di Tool-Eval Bench 3.2 (registry ALL_SCENARIOS, handler e
  evaluate originali, primitive ScenarioState/ToolCallRecord/
  ToolResultRecord, noise_reference_date), eseguiti dalla CLI originale o
  dai server callback che li invocano invariati.
- Nessuna evidenza di successo è fabbricata; ogni esito deriva da
  richieste, effetti e report reali del banco di test; gli esiti sfavorevoli
  sono riportati onestamente (campagna resilience: RAW fallisce onestamente,
  OI recupera solo tramite retry governato).

## 4. Elementi aperti (non blocchi di sviluppo)

1. G-R08-P09 pilot reale (30 esecuzioni sullo Spark, modello attualmente
   attivo, concorrente 1, resume abilitato, nessuna modifica a container o
   runtime): PRONTO, in attesa dell'autorizzazione esplicita di Manu;
   smoke test TC-01 nelle tre modalità prima del pilot completo.
2. Campagna completa (414 esecuzioni): dopo verifica dei risultati del
   pilot.
3. G-R09: questa certificazione resta bozza fino alla conferma esterna.
4. G-R10 cutover di produzione: BLOCKED senza autorizzazione esplicita.

## 5. Criteri di completamento

- Conferma esterna totale (unico criterio di stop del programma).
- Verifica suite completa verde (seriale) a ogni consegna.
- Push + `ls-remote` verificati a ogni consegna.
