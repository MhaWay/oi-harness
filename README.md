# OI — Assistente personale governato, locale e portabile

**Versione:** 0.1.0-alpha.1 (27 dicembre 2026) · **Licenza:** Apache-2.0 · **Nodo:** ≥ 23.6 (TypeScript eseguito con `--experimental-strip-types`, nessun modulo nativo)

OI è un assistente personale che gira **sul tuo computer**: un gateway locale
(HTTP/WebSocket/JSON-RPC), una chat_runtime governato, un configuratore
conversazionale (Wizard Chat), una memoria bitemporale, dispositivi e canali
(opzionali). Nada cloud obbligatorio: il modello può essere locale (vLLM,
Ollama, LM Studio) o cloud, scelto da te durante il primo avvio.

Questa Alpha 1 è pensata per i **tester**: un pacchetto portabile
(auto-contenuto, senza ambiente di sviluppo) che si estrae, si avvia e si
configura conversazionalmente.

---

## 1. Installazione e primo avvio (pacchetto portabile)

Pacchetti Alpha 1 (directory dedicata `OI-Alpha-1-0.1.0-alpha.1`, mai
sovrascrive installazioni esistenti):

| Archivio | Piattaforma | Stato verifica |
|---|---|---|
| `OI-Alpha-1-linux-arm64.tar.gz` | Linux ARM64 (es. DGX Spark) | **VERIFICATO** — estratto, avviato, esperienza completa dimostrata |
| `OI-Alpha-1-linux-x64.tar.gz` | Linux x64 | build strutturale — avvio non ancora verificato su host reale |
| `OI-Alpha-1-win-x64.zip` | Windows x64 | build strutturale — avvio non ancora verificato (junction creati a runtime da `oi.bat`, senza admin) |

Ogni archivio ha il proprio `.sha256` accanto (verifica integrità:
`sha256sum -c`). Dentro: `VERSION` (versione + commit + piattaforma +
provenienza del runtime Node), launcher (`oi.sh` / `oi.bat`, più
`oi-doctor` e `oi-recover`), runtime Node bundlato, sorgenti applicativi.

Avvio:

```bash
# Linux
tar xzf OI-Alpha-1-linux-arm64.tar.gz
cd oi-alpha1-linux-arm64 && ./oi.sh
# Windows: doppio clic su oi.bat (nessun privilegio amministrativo richiesto)
```

Il launcher avvia il gateway in background, attende che sia sano (health
poll), **apre il browser automaticamente** e stampa nel terminale:

```
bootstrap code (one-time, valid 10 min): XXXX-XXXX
open http://127.0.0.1:8710 in your browser and enter the code.
manual fallback (unchanged): open http://127.0.0.1:8710?token=<token>
```

Il **codice di avvio** è one-time (10 minuti, un solo uso): si inserisce una
volta sola nella card di bootstrap della UI e diventa una sessione cookie
(esistente AuthStore — nessun secondo sistema di identità, nessun token
amministrativo permanente in URL, log o cronologia). Il percorso manuale con
token resta invariato come fallback.

## 2. Configurazione conversazionale (Wizard Chat)

Al primo avvio il wizard ti accompagna in linguaggio naturale:

1. **Nome e obiettivo** — «Come posso chiamarti?», «A cosa ti serve?».
2. **Collegamento modello** — percorsi realmente disponibili: modello su
   questo computer, server della tua rete, servizio cloud, «continua senza
   modello». Il modello viene **verificato** (endpoint raggiungibile +
   modello presente) prima di essere usato.
3. **Funzionalità** — memoria, progetti, cartella di lavoro: ogni voce
   richiede il tuo consenso esplicito (propose → preview → apply governato).
4. **Cartella di lavoro** — «Vorrei autorizzarti a lavorare soltanto in
   questa cartella»: la cartella viene validata (assoluta, esistente),
   proiettata nello stato consumato e **applicata** dal runtime.
5. **Completamento** — verifica finale e passaggio alla chat ordinaria.

Dopo il riavvio, OI **riprende da dove eri**: il provider configurato viene
recuperato e la sua disponibilità riverificata con una procedura limitata
(cap 4 s) senza ripetere l'onboarding; se il modello non è raggiungibile,
restano accessibili le funzionalità deterministiche (degrazione gracevole,
mai un falso successo).

## 3. Uso quotidiano

- **Chat ordinaria** con il modello configurato; strumenti locali: `read_file`,
  `write_file`, `edit_file`, memoria (`memory_search`/`memory_add`), note,
  `share_file`, `web_fetch`, ecc.
- **Perimetro di lavoro** (se autorizzato): lettura/scrittura file **confinate
  alla cartella** — percorsi relativi risolvono dentro, percorsi assoluti
  fuori sono rifiutati; con perimetro attivo `exec`/`process` (shell) sono
  rifiutati: una shell non vincolata renderebbe inefficace il perimetro.
- **Richiamo delle autorizzazioni**: «Quali autorizzazioni ti ho concesso?»
  — il modello legge lo stato applicato reale (`get_setup_status` →
  `appliedConfiguration`), mai una memoria fabricata.
- **Persistenza**: conversazioni, memoria, configurazione e perimetro
  sopravvivono a riavvii e aggiornamenti (stesso data dir `~/.o-harness`,
  separato dalla cartella di estrazione).
- **Arresto e recupero**: chiusura governata (SIGINT/SIGTERM rilasciano
  porta/lock/journal); un crash lascia un `restore.lock` e il boot successivo
  si rifiuta con guida esatta — recupero esplicito `instances recover` o
  launcher `oi-recover`.
- **Diagnostica esportabile**: `oi-doctor` / `doctor --export` produce un
  bundle JSON con **redazione attiva** dei segreti (token, apiKey, header);
  conversazioni, memoria personale, cronologie e credenziali dei dispositivi
  sono strutturalmente escluse.

## 4. Modello di governance (sintesi)

- **Governed-by-default**: il percorso OI (governato) è il default; il
  percorso legacy esiste ma non è il default di prodotto.
- **Contratti congelati** (A–F, `docs/G001_CONTRACT_V02.md`): nessun secondo
  IAM, nessun kernel di esecuzione, nessun cognitive runtime, nessun message
  broker, nessun fork del PairingStore. Vietati: `automatic_resume`,
  `blind_effect_replay`, `automatic_legacy_fallback`, `policy_downgrade`,
  `synthetic_success_evidence`, `new_dependencies`.
- **AUTH-06**: il gate di dispatch live non è mai rilassato.
- **EXEC-F03**: le operazioni locali sono governate da policy a ruoli
  (read/write/admin); con perimetro attivo la superficie di mutazione è
  confinata al perimetro stesso.
- **EffectClass**: esattamente `idempotent | non_idempotent | unknown`.
- **Seam discipline**: ogni componente sperimentale è un'opzione di funzione;
  assente ⇒ baseline byte-identico; presente ⇒ additivo, reversibile,
  fail-closed.
- **Fail-closed ovunque**: configurazione illeggibile o malformato ⇒ rifiuto
  prudenziale (la perdita di configurazione non amplifica mai l'autorità);
  sink assente ⇒ apply preview-only; probe fallito ⇒ nessun successo
  fabricato.

## 5. Architettura (monorepo `o-harness`)

| Pacchetto | Ruolo |
|---|---|
| `packages/core` | chat runtime, execution adapter, journal, effect coordinator, execution contexts |
| `packages/protocol` | tipi e contratti RPC/WS condivisi |
| `packages/gateway` | HTTP/WS server, RPC router, registri device, auth (AuthStore), audit, wizard backend, packaging |
| `packages/cli` | CLI `oi` (gateway start/stop, doctor, instances, pair, chat, …) |
| `plugins/device-local` | plugin device locale di default (exec/fs read-write confinati dal perimetro) |

Superfici: WS `/api?token=…` (RPC), `/node` (device remoti), `/wizard`
(UI configuratore), `/bootstrap/local` (scambio codice one-time), `/health`.
Autenticazione: password master (scrypt), OAuth, sessione `local-bootstrap`
(cookies HttpOnly SameSite=Lax), token bootstrap manuale. Audit:
`<dataDir>/audit/audit.jsonl`.

## 6. Stato di verifica (onestà per piattaforma e per capacità)

Scala **L0–L4**: L0 assente/progettata · L1 implementata, verifica
insufficiente · L2 verificata isolatamente · L3 integrata e verificata nel
percorso applicativo · L4 verificata attraverso il prodotto installato.

- **Suite offline: 275/275 verdi** (`node scripts/test-runner.mjs --category
  all`; manifest `scripts/g001-test-manifest.json`, 276 suite classificate,
  live-smoke esclusa senza `--include-live`).
- **Capacità prodotto: 103** (matrice normalizzata; riconciliazione
  dall'inventario storico 112 in `docs/INDEX.md` e registro privato).
- **L4 = 6** capacità verificate attraverso il prodotto installato
  (Wizard Chat, export diagnostico, packaging portabile†, lifecycle
  governato, bootstrap locale†, perimetro di lavoro†) — tutte verificate su
  **linux-arm64 (DGX Spark, NVIDIA GB10, Ubuntu 24.04)** con modello locale
  reale (qwen4-35b via vLLM). † = platform-scoped: altre piattaforme restano
  strutturali finché non verificate su host reale.
- **Esperienza completa WC16** dimostrata 24/24 sul pacchetto estratto:
  bootstrap → sessione cookie → Mode B reale → autorizzazione cartella →
  nota creata → richiesta fuori perimetro rifiutata (modello + witness
  deterministico) → chiusura/riapertura → richiamo autorizzazioni → rilettura
  nota.

## 7. Limiti noti (Alpha 1)

- Perimetro di lavoro: vincola `fs.read`/`fs.write`; `exec`/`process` sono
  rifiutati con perimetro attivo. Residuo documentato: un processo locale
  ostile con già accesso di scrittura alle directory del perimetro può
  vincere una race check-then-act (minimo, stesso tick) — il perimetro
  protegge dal modello/chiamante remoto, non da un processo root locale.
- Bootstrap: codice one-time in memoria (10 min, single-use); riavvio del
  gateway richiede un nuovo codice.
- Windows: junction runtime creati da `oi.bat`; avvio non ancora verificato
  su host reale (verifica pendente: host Windows non raggiungibile questo
  round).
- Degrado modello: se il provider non è raggiungibile, Mode A deterministico
  resta accessibile; nessun falso successo.
- Alpha 1 esclude: RAG/knowledge base (rinviato), capacità L0 (chronologies,
  browser automation, vision/generation immagini), overlay networking,
  Obsidian default non testato.

## 8. Sviluppo

```bash
pnpm install
node scripts/test-runner.mjs --category all     # suite offline completa
node scripts/test-runner.mjs --suite <id>       # singola suite
node packages/cli/src/bin.ts gateway start       # dev locale (ws://127.0.0.1:8710)
```

- Quickstart CLI storico: [docs/CLI-QUICKSTART.md](docs/CLI-QUICKSTART.md).
- Indice completa della documentazione: [docs/INDEX.md](docs/INDEX.md).
- Convenzioni: branch `feat/oi-alpha-integration`; ogni `*.test.ts` è
  classificato nel manifest; blob committati LF puri; nessun merge su main
  da questo ramo; directory private/operative fuori dal repo.

## 9. Registri operativi (privati, fuori dal repo)

Registro di coordinamento, matrici capacità (originale/normalizzata/
riconciliazione) e staging di consegna privata vivono **fuori** dal repo
(`.oi-sync-private/`), mai committati.
