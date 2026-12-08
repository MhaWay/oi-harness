# RFC-0003 — Presence & Attention Runtime (pianificato)

Status: PIANIFICATO

## Elementi chiave
- Presence Runtime + Attention Scheduler: l'LLM è l'ULTIMO livello della pipeline eventi, non il primo.
- Identità causale degli eventi: distinguere eventi utente da eventi generati da OI, per evitare loop di reazione a se stesso.
- Stato nodo distinto in: disponibilità / raggiungibilità / freschezza / capacità operative (non solo on/off).

## Harness Torture Suite (cresce con la tranche)
10.000 eventi duplicati; modello che ripete l'azione; crash durante tool call; contesto oltre budget;
dispositivo offline; cambio modello; evento generato da OI che ri-scatta OI.

## Stato
Pianificato. La Torture Suite nasce in Tranche A e cresce nelle tranche successive.
