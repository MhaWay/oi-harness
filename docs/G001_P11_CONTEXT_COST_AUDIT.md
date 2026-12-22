# G-R08-P11 — Context Cost Audit (decomposizione offline dei 199.389 token input OI)

Metodo: ricostruzione DETERMINISTICA offline (nessuna nuova inferenza; guardia
offline P10-BC02 attiva — ZERO richieste al provider, contatore verificato).
Script: `scripts/g001-p11-context-audit.mjs` (main-guard, import-safe).
Output JSON preservato: `/home/mhaway/benchmarks/oi-pilot-2026-12/p11-context-audit.json`.

## Classificazione (rigorosa, per categoria)

- **MEASURED**: dai record persistiti del pilot (catture usage del gateway,
  aggregate per combinazione in state-pilot.json).
- **RECONSTRUCTED**: ricomputato deterministicamente offline con STESSO
  compilatore (buildAuthoritativeContext), STESSI input (store runtime
  preservati del pilot, catalogo scenario via chat-server, CHAT_SYSTEM via
  parsing file-only di chat.ts) — nessuna inferenza, nessuna euristica.
- **ESTIMATED**: stime chars→token (euristica chars/4), dichiarate come
  stime (nessun tokenizer esatto offline).
- **NOT_MEASURED**: decomposizione per-richiesta (crescita cronologia,
  risultati tool, variazione per-richiesta) — il pilot precede
  l'strumentazione per-richiesta; metodologia + strumentazione pronte per
  la campagna completa.

## Base statica per richiesta (RECONSTRUCTED + ESTIMATED)

| Componente | chars | token stimati | Note |
|---|---|---|---|
| CHAT_SYSTEM (prompt comune) | 772 | 193 | condiviso LEGACY/OI; parsing file-only |
| Sezioni compilate OI (foundation+execution+session-history+current-message) | 790 | 173 | identity/foundation/execution + cronologia preservata + messaggio corrente |
| Catalogo tool (12 tool, shape OpenAI) | ~4.2k | 1.059 | sia LEGACY che OI lo inviano per-richiesta |
| **Base statica OI per richiesta** | | **1.425** | messaggi 366 + tools 1.059 |
| **Base statica LEGACY per richiesta** | | **1.257** | CHAT_SYSTEM + tools JSON + task |

**Delta same-turn OI vs LEGACY: +168 token stimati (+13%)** — il contesto
compilato OI (identità/policy/istruzioni cognitive + contesto dispositivo/
memoria) aggiunge solo ~13% sulla base statica LEGACY. Le istruzioni di
governance sono una FRAZIONE MINORITARIA del costo OI. **Precisazione
(REV-G-001-24 §1):** il differenziale AGGREGATO fra LEGACY e OI NON
dimostra quanta parte sia effettivamente ELIMINABILE — è un delta di
composizione, non una prova di eliminabilità.

Disclosure: la ricostruzione usa lo stato preservato (cronologia sessione
minima) e il catalogo/task di TC-11; la base statica è indipendente dallo
scenario tranne il messaggio task (piccolo). La cronologia per-combinazione
del pilot cresceva per turno (componente dinamica — vedi sotto).

## Totali campagna (MEASURED) e limite residuo dinamico

| Mode | Totale input (MEASURED) | Inferenze persistite | Base statica × inferenze (limite ripetizione, ESTIMATED) | Residuo dinamico (limite superiore, ESTIMATED) |
|---|---|---|---|---|
| RAW | 53.243 | NOT_MEASURED (0/10 persistiti) | — | — |
| LEGACY | 174.477 | 31 (9/10 record; 1 mancante dichiarata) | 38.967 | 135.510 (78%) |
| OI | 199.389 | 31 (8/10 record; 2 mancanti dichiarate) | 44.175 | 155.214 (78%) |

> **Precisazione (REV-G-001-24 §1):** il 78% è un **residuo STIMATO**
> (limite superiore ESTIMATED), non una misura per-richiesta. La sua
> attribuzione INTEGRALE a memoria e cronologia richiede misurazioni
> per-richiesta (NOT_MEASURED per il pilot): il residuo è DINAMICO (coda
> re-inviata), ma la ripartizione memoria/cronologia/altro non è misurata.

**Correzione dell'attribuzione P09 (trasparenza intellettuale):** il report
P09 attribuiva il sovraccarico OI (~3,7x RAW) a "system prompt + catalogo
tool". Questo audit mostra che la base statica (prompt+catalogo) è solo
~1,4k token richiesta (≈7% della media OI per-richiesta 6,4k) e che il
costo DOMINANTE è la componente DINAMICA: il percorso gateway (LEGACY e OI)
re-invia cronologia completa + catalogo completo a ogni inferenza, mentre la
CLI originale RAW usa un formato per-richiesta più leggero (prompt + lista
nomi tool + cronologia breve). Il delta OI−LEGACY (+13%) è piccolo: la
regressione NON è causata dalle istruzioni di governance in sé.

## Decomposizione per categorie (richiesta dal revisore)

| Categoria | Valore | Classificazione |
|---|---|---|
| System prompt comune | 193 tok est | RECONSTRUCTED+ESTIMATED |
| Identità+policy+istruzioni cognitive | ~141 tok est (foundation 108 + execution 33) | RECONSTRUCTED+ESTIMATED |
| Catalogo tool+schemas | 1.059 tok est per richiesta | RECONSTRUCTED+ESTIMATED |
| Memoria+contesto dispositivo | minimo da stato preservato (~47 tok est); cronologia pilot cresciuta per turno | RECONSTRUCTED (stato preservato) + NOT_MEASURED (crescita per-richiesta) |
| Cronologia+risultati tool | componente dominante (residuo dinamico 155k OI / 135k LEGACY) | NOT_MEASURED per-richiesta (limite superiore ESTIMATED) |
| Reinferenze+ripetizioni statiche | base statica × 31 inferenze ≈ 44k (limite ripetizione OI) | RECONSTRUCTED×MEASURED (conteggi) + ESTIMATED |
| Residui non attribuibili | delimitati: residuo dinamico = totale − ripetizione statica; decomposizione per-richiesta NOT_MEASURED | ESTIMATED (upper bound) + NOT_MEASURED |

## Separazioni (richieste)

- **Riutilizzabili via prefix cache**: base statica (identica tra le
  richieste di una combinazione) — la prefix cache vLLM rende il RECOMPUTE
  economico, ma i token restano contati per-richiesta.
- **Dinamici**: crescita cronologia + risultati tool + variazione
  per-richiesta (dominante; NOT_MEASURED per il pilot).
- **Duplicati**: la base statica è re-inviata a ogni re-inferenza (OI TC-52:
  5 richieste × 1,4k ≈ 7k solo ripetizione statica).
- **Necessari per governance**: strati identity/foundation/execution +
  contesto dispatch-gate — REQUIRED dal design governato (ACTIVE-01..10);
  rimuoverli NON è un'opzione. Ridurne la PRESENTAZIONE (catalogo dinamico,
  policy compatte) è la leva P12, non la rimozione.
- **Contestualmente irrilevanti**: evidenza TC-11 — la presentazione a
  catalogo pieno ha spostato il modello verso l'uso del tool dove RAW
  mostrava restrizione. Governance-required (il modello deve vedere i
  tool) ma la PRESENTAZIONE (schema pieno 12 tool vs sottoinsieme dinamico)
  è leva di composizione del contesto (P12 V2).

## Classificazione a quattro vie (REV-G-001-23)

Distinzione richiesta dal revisore, con analisi separata di costo in token /
pressione sulla KV cache / costo computazionale effettivo:

| Via | Categorie | Costo token | Pressione KV cache | Costo computazionale |
|---|---|---|---|---|
| **Indispensabile per l'esecuzione corrente** | CHAT_SYSTEM identità + catalogo tool + contesto dispatch-gate + messaggio task corrente | contati per-richiesta (base statica ~1,4k est/request) | identici tra le richieste di una combinazione — la prefix cache assorbe il recompute | ~zero dopo la prima richiesta (prefix cache hit) — **IPOTESI**, non misurato (vedi Correzioni §1) |
| **Condizionale caricabile su richiesta** | contesto memoria, contesto dispositivo, cronologia completa | componente DOMINANTE (residuo dinamico ~78% dell'OI) — re-inviato integralmente a ogni re-inferenza | la crescita della cronologia invalida la prefix cache oltre la base statica — pressione crescente per turno | reale (recompute della coda non-cachata) — **leva P12 V2** (compaction, esposizione dinamica) SENZA toccare le garanzie di governance |
| **Ridondante già garantito dal runtime** | invarianti di governance che il runtime impone ASTRATTO dal contesto (guardia uncertain_effect, enforcement dispatch-gate, provenance, fail-closed) | frazione minoritaria (P11: istruzioni governance ~13% delta vs LEGACY) | statica (prefix-cacheable) | ~zero (prefix cache) — IPOTESI, non misurato; rimuoverle dal contesto NON indebolisce la garanzia (il runtime la impone); può influire sulla qualità di scelta del modello |
| **Ripetuto beneficiario della prefix cache** | base statica (CHAT_SYSTEM + sezioni compilate + catalogo + task) re-inviata a OGNI re-inferenza (TC-52: 5 richieste × ~1,4k) | limite ripetizione statica ~44k (OI, conteggi MEASURED × base ESTIMATED) | BASSE per la base statica (prefix cache hit); ALTE per la coda dinamica | ~zero per la base statica (prefix cache hit) — **IPOTESI**, non misurato (vedi Correzioni §1) |

**Distinzione chiave (come richiesto):** costo in token (contato per-richiesta)
vs pressione sulla KV cache (la prefix cache mitiga il recompute) vs costo
computazionale effettivo (~zero dopo la prima richiesta per la base statica).
Questi tre devono essere valutati SEPARATAMENTE: la base statica ripetuta ha
costo in token ma costo computazionale ~zero (prefix cache); la coda dinamica
ha costo in token E pressione KV E costo computazionale reali — è lì che P12
V2 agisce.

## Correzioni metodologiche (REV-G-001-24 §1)

Tre precisazioni metodologiche del revisore, registrate (non bloccano P12):

1. **Prefix cache — costo computazionale = IPOTESI.** Il costo
   computazionale prossimo allo zero della componente statica rimane
   un'ipotesi, NON una misura. vLLM può riutilizzare il prefisso condiviso
   disponibile in cache, evitando il relativo lavoro di prefill; anche una
   cronologia crescente può condividere parte del prefisso precedente.
   Le affermazioni "~zero costo computazionale" in questo documento sono
   etichettate IPOTESI.

2. **Residuo dinamico 78% = RESIDUO STIMATO.** Classificarlo come residuo
   stimato (limite superiore). La sua attribuzione integrale a memoria e
   cronologia richiede misurazioni per-richiesta (NOT_MEASURED per il
   pilot): il residuo è la coda dinamica re-inviata, ma la ripartizione
   memoria/cronologia/altro non è misurata.

3. **Contesto ridondante — delta aggregato ≠ prova di eliminabilità.** Il
   differenziale aggregato fra LEGACY e OI (~13%) NON dimostra quanta parte
   sia effettivamente eliminabile: è un delta di composizione del contesto,
   non una prova che quelle istruzioni siano eliminabili senza effetti.

## implication per P12 (design sperimentale)

La leva maggiore NON è il testo delle istruzioni di governance (~13% delta
vs LEGACY) ma il re-invio per-richiesta di cronologia+catalogo (componente
dinamica ~78%). Le quattro varianti richieste dal revisore restano valide:
V0 (baseline congelata), V1 (correzione semantica read-only — target TC-14),
V2 (riduzione contesto cognitivo — target: ripetizione statica + presentazione
catalogo), V3 (V1+V2). Il budget inferenze sarà proposto nel doc P12.
