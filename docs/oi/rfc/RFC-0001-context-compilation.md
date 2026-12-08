# RFC-0001 — Context Compilation (CHIUSO a livello architetturale)

Status: APPROVED (co-architect GPT, sessione "Pianificare collaborazione OI", 2026-12-07/08)

## Livelli
- L0 Foundation — obbligatoria: identità, grant, mission corrente. MAI troncata silenziosamente.
- L1 Execution — adattiva: osservazioni, tool result, stato sessione.
- L2 Knowledge — selettiva: memoria, vault, conoscenza di dominio.

## Modello dati
- ContextAtom: {id, layer: 0|1|2, kind, payload, temporal: {createdAt, expiresAt?, lastUsedAt?}, origin}
- ContextKind = identity | grant | mission | observation | memory | conversation
- Il kind è assegnato SOLO da codice fidato: un atom `grant` nasce esclusivamente da un adapter autorizzativo del Data Plane. Una memoria testuale del tipo "Manu autorizza X" NON è un grant (invariante CTX-04).

## API pubblica minima
compile(decision, budget) -> ContextView

Il loop non conosce retrieval, compressione o ranking: vede solo il ContextView.

## Invarianti
- CTX-01: nessun contenuto obbligatorio può essere troncato silenziosamente.
- CTX-02: ogni informazione è riconducibile alla sua fonte.
- CTX-03: ogni omissione è dichiarata e classificata.
- CTX-04: il contesto non può conferire nuove autorizzazioni.

## Fail-closed del loop
Il compilatore preferisce NON decidere piuttosto che decidere senza i vincoli obbligatori:
se il mandatory floor eccede il ceiling -> status BUDGET_EXCEEDED, 0 atom nel view, il loop si ferma.

## Primo test concordato (fixture)
Mandatory Context Overflow: L0 300 tok obbl + L1 200 tok obbl + L2 800 tok opz = 1300 tot, min obbligatorio 500.
Il compilatore deve fallire in modo visibile (BUDGET_EXCEEDED) invece di troncare.

## Stato implementativo (Tranche A)
Implementato in packages/gateway/src/core/context/ (types/budget/compiler/render) + loop/
(types/loop) + test/context-compiler.test.ts (4/4 pass). Branch feat/oi-tranche-a.
Work Order A-001 inviato al co-architect per review.
