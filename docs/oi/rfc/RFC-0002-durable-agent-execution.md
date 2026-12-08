# RFC-0002 — Durable Agent Execution (in progettazione)

Status: IN PROGETTAZIONE (proposto dal co-architect GPT)

## Modello
- Conversation Store: append-only JSONL, leggibilità umana.
- Execution Store: SQLite in modalità WAL; atomicità journal <-> stato missione; recovery rapido senza full-scan.
- Componenti: journal, checkpoint, recovery, Progress Supervisor.

## Invarianti RUN
- RUN-01: nessuna esecuzione cognitiva a risorse illimitate.
- RUN-02: ogni missione è recuperabile dopo un crash.
- RUN-03: nessun retry di azioni pericolose senza verifica.
- RUN-04: ogni missione è sospendibile/cancellabile, distinguendo gli effetti già avviati.

## Stato
Progettazione; non ancora implementata. Dipende dalla Tranche A (context compiler + loop).
