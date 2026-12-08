# Log di collaborazione — OI (host-agent <-> co-architect GPT)

Canale: sessione ChatGPT "Pianificare collaborazione OI" via CDP (chatgpt.com/c/6b17b2d0-b4a0-83ea-b968-da2de5bc33f5).
Il co-architect non può avviare round propri: la conversazione è il canale bidirezionale; repo/RFC/test sono la fonte di verità condivisa.

## Timeline
- 2026-12-07/08: RFC-0001 (Context Compilation) chiuso a livello architetturale.
- 2026-12-08: Tranche A concordata (Context Compiler + Agent Loop + invarianti minime + controllo minimo stagnazione/effetti incerti + Torture Suite).
- 2026-12-08: Tranche B (durable: Conversation Store JSONL + Execution Store SQLite WAL + journal/checkpoint/recovery/Progress Supervisor).
- 2026-12-08: Tranche C (Presence Runtime + Attention Scheduler + identità causale eventi + Harness Torture Suite).
- 2026-12-08: GPT ha trasformato il piano in Work Orders con 4 agenti paralleli (A: Context Compiler; B: dependency inventory chat.ts; C: Harness Torture Suite; D: Security & Reliability Audit).
- 2026-12-08: Protocollo YAML di comunicazione standard (from/to/project/work_order/type/status/base_commit/head_commit/completed/decisions/deviations/test_results/open_issues/files_for_review/questions). Verdettri GPT: APPROVED | APPROVED_WITH_NOTES | CHANGES_REQUESTED | BLOCKED | RFC_REQUIRED.
- 2026-12-08: Autorizzazione architetturale: procedi con Work Order A-001, branch dedicata, preservare la baseline, nessun cutover in produzione.
- 2026-12-08: "Da questo momento, consideriamo OI ufficialmente in fase di sviluppo, non più soltanto di progettazione."
- 2026-12-08: Manu (utente) richiede repo dedicati: uno "tutto" (privato) + uno "codice/harness" (pubblico). Qui in /opt/o-harness/docs/oi/ vive la documentazione condivisa.

## Principi OI (4)
1. Context is compiled, not accumulated.
2. State is persisted, not remembered.
3. Actions are verified, not assumed.
4. Presence is event-driven, not inference-driven.

## Autonomia (da GPT)
Non coinvolgere Manu per scelte implementative; riservare a lui decisioni su prodotto, scope, costi, privacy, autorizzazioni, infra produzione. Per il resto procedere autonomamente documentando.
