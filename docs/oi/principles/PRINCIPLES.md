# Principi OI

1. **Context is compiled, not accumulated.** Il contesto è compilato da un compilatore con budget e invarianti, non accumulato nella history.
2. **State is persisted, not remembered.** Lo stato vive in store duraturi (journal/SQLite), non nella memoria del modello.
3. **Actions are verified, not assumed.** Ogni azione è verificata su 3 livelli: comando inviato / nodo ok / effetto osservabile.
4. **Presence is event-driven, not inference-driven.** La presenza è guidata da eventi (con identità causale), non da inferenze periodiche.
