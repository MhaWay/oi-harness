# Agent Loop — decisione di design

## Stati
PLAN -> ACT -> OBSERVE -> DECIDE {continue | replan | ask | halt}

## Failure handling
NON è una state machine. È una funzione observe(error) -> {retry | replan | escalate} con budget per causa.
Il co-architect contesta che la categoria dell'errore da sola non basta (3 errori di rete diversi
richiedono trattamenti diversi): i budget per causa sono rimandati alla Tranche B (modulo Recovery).

## Verifica azioni (3 livelli)
1. comando inviato al nodo;
2. il nodo ha risposto ok;
3. l'effetto atteso è osservabile. (il co-architect vuole il 3° livello)

## Stato implementativo
runLoop minimo (4 stati) in packages/gateway/src/core/loop/loop.ts; loop/types.ts.
Il loop non conosce il retrieval/compressione del contesto (vede solo ContextView).
