# OI-UI-001 — Fase A: Inventario superfici WebUI, architettura di navigazione e contratto degli stati visuali

Tranche: OI-UI-001 — Complete Experience Redesign (REV-UI-001-01, Fasi A+B autorizzate).
Branch: `feat/oi-ui-001-experience-redesign` — base documentata: commit `4915111` (HEAD di `feat/oi-alpha-integration` al momento dell'avvio).
Data: 2026-12-29. Identità commit: MhaWay <Manu573@live.it>.

---

## 1. Inventario completo delle superfici WebUI (stato al commit base)

Tutte le superfici sono servite da `packages/gateway/src/gateway.ts` (handler HTTP):

| Superficie | Route | File | Righe | Descrizione |
|---|---|---|---|---|
| WebUI principale (SPA) | `/` e `/index.html` | `ui/index.html` + `ui/app.js` + `ui/client.js` + `ui/style.css` | 141 + 4362 + 63 + 532 | Monolite vanilla JS: 15+2 sezioni in sidebar, chat, dashboard, impostazioni. Rendering via `innerHTML` con funzione `md()` propria. |
| WebUI mobile | `/m` e `/m/index.html` | `ui/mobile.html` + `ui/mobile.js` (stesso `style.css`, `client.js`) | 107 + 875 | Variante mobile della chat (drawer, composer adattato). Renderer messaggi DISTINTO da app.js (duplicazione attuale). |
| Wizard Chat (configuratore) | `/wizard` | `ui/wizard-chat/index.html` + `ui/wizard-chat.js` + `client.js` | 355 + 1694 + 63 | Onboarding/configuratore full-screen. Ha il proprio renderer messaggi (`appendRichText`/`addMsg`) — DUPLICAZIONE da colmare in Fase C. |
| WebUI legacy | `/legacy` | `src/webui.ts` (costante `WEBUI_HTML` inline) | — | Superficie storica inline nel codice TS. |
| Service worker | `/sw.js` | `ui/sw.js` | 35 | Cache offline. |
| PWA manifest | `/manifest.webmanifest` | `ui/manifest.webmanifest` | 25 | theme-color `#0d1117`. |
| Asset statici | `/assets/<name>` | `ui/*` (nome piatto, sanitizzato `[^a-z0-9.-]`) | — | La route serve SOLO file piatti dalla directory `ui/` (niente sottodirectory). MIME: .css/.js/.html. ETag + gzip. |
| Icone | `/icon.svg`, `/maskable-icon.svg`, `/favicon.*` | `ui/icon.svg` etc. | 5 | Logo "O". |

Osservazioni tecniche rilevanti per il redesign:

1. **Nessun framework**: tutto vanilla JS + CSS manuale. Il redesign mantiene vanilla JS (nessuna migrazione di framework), organizzando il codice in moduli ES (`<script type="module">`) con componenti separati per responsabilità (spec §20 UI-19: "non un altro monolite").
2. **Duplicazione renderer**: `app.js` (bubble/md/fileCard/stepsHost), `mobile.js` e `wizard-chat.js` (appendRichText/addMsg) hanno TRE renderer messaggi diversi. La nuova implementazione introduce UN SOLO set di componenti (`uix-*`) usato dalla reference implementation; l'integrazione progressiva nelle superfici esistenti avviene nelle Fasi successive (contratto documentato in §7, nessuna duplicazione introdotta).
3. **CSP**: `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'` ⇒ niente CDN, tutto locale.
4. **Asset route piatta**: i nuovi file `uix-*` vivono in `ui/` e sono serviti da `/assets/<nome>` senza modifiche al gateway (zero modifiche backend in questa tranche).
5. **Icone attuali**: emoji nel testo (💬🎙️📊…) — il design system le sostituisce con icone SVG inline (niente emoji come icone primarie).

## 2. Mappatura funzionalità attuali — 15 sezioni sidebar (+2 gated)

Nessuna sezione diventa irraggiungibile. Mappatura sezione attuale → nuova collocazione (spec §2 UI-01: riorganizzazione in OI / Spazio di lavoro / Recenti / Area inferiore; le funzionalità tecniche vengono "rehomed"):

| # | Sezione attuale (data-view) | Funzione attuale | Nuova collocazione |
|---|---|---|---|
| 1 | Chat (`chat`) | Conversazione principale con streaming, storico, allegati, slash | **OI → Conversazione** (superficie primaria) |
| 2 | Realtime (`realtime`) | Conversazione vocale realtime | **OI → Tempo reale** |
| 3 | Overview (`overview`) | Panoramica contatori/stato runtime | **Recenti → Panoramica** |
| 4 | Sessions (`sessions`) | Elenco sessioni, export markdown | **Recenti → Conversazioni recenti** (fusione con la mini-lista attuale) |
| 5 | Minions (`minions`) | Assistenti autonomi (lifecycle) | **Spazio di lavoro → Assistenti** |
| 6 | Scheduler (`scheduler`) | Attività programmate | **Spazio di lavoro → Pianificazione** |
| 7 | Initiative (`initiative`) | Proattività/iniziativa dell'assistente | **OI → Iniziativa** |
| 8 | Memory (`memory`) | Memoria: ricerca, add, update, forget | **Spazio di lavoro → Memoria** |
| 9 | Tools (`tools`) | Registro capacità/strumenti | **Spazio di lavoro → Strumenti** |
| 10 | Projects (`projects`) | Progetti e note | **Spazio di lavoro → Progetti** |
| 11 | Self / "Quello che vedo" (`self`) | Vista di ciò che l'assistente osserva | **Area inferiore → Quello che vedo** |
| 12 | Connections (`connections`) | Connessioni/overlay | **Area inferiore → Connessioni** |
| 13 | Devices (`devices`) | Dispositivi collegati/autorizzati | **Area inferiore → Dispositivi** |
| 14 | Logs (`logs`) | Registro eventi/audit | **Area inferiore → Registro** |
| 15 | Settings (`settings`) | Impostazioni | **Area inferiore → Impostazioni** |
| G1 | Dashboard permessi (`dashboard`, gated p16Dashboard) | Dashboard autorizzazioni owner | **Area inferiore → Permessi** (resta gated come oggi) |
| G2 | WhatsApp (`whatsapp`, gated whatsappTransport) | Dashboard connessione WhatsApp | **Area inferiore → WhatsApp** (resta gated come oggi) |

Regola di non-regressione: ogni voce resta raggiungibile dalla sidebar nuova; le voci gated restano nascoste finché il gate non è attivo (comportamento invariato).

## 3. Design system (implementato in `uix-tokens.css` + `uix-base.css`)

### 3.1 Tema e colori

Tre temi: **scuro** (default), **chiaro**, **sistema** (`prefers-color-scheme`). Token centralizzati come custom properties CSS (`uix-tokens.css`). Identità: "quiet intelligence" — fondo neutro, un solo accent ambrato usato con parsimonia, semantica separata per gli stati operativi.

Gruppi di token: superfici (`--oi-bg`, `--oi-surface`, `--oi-surface-raised`, `--oi-border`, `--oi-border-subtle`), testo (`--oi-text`, `--oi-text-secondary`, `--oi-text-tertiary`), accent (`--oi-accent`, `--oi-accent-strong`, `--oi-accent-soft`), semantica stati (`--oi-ok`, `--oi-warn`, `--oi-error`, `--oi-uncertain`, `--oi-info`), bolle messaggio (`--oi-user-bubble`).

Ogni stato operativo NON è indicato solo dal colore: sempre icona + testo (WCAG 2.2 AA, spec §21 UI-20).

### 3.2 Tipografia (OFFLINE, nessun CDN)

- Interfaccia: `Inter, Geist, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`.
- Codice: `"JetBrains Mono", "SFMono-Regular", ui-monospace, Consolas, "Liberation Mono", monospace`.
- I font nominali (Inter/Geist/JetBrains Mono) sono usati SE installati localmente; altrimenti fallback di sistema. Nessun download remoto, nessuna CDN. Dichiarazione: la tranche grafica NON include l'embedding dei file font binari (la route `/assets/` legge i file come testo UTF-8; l'embedding woff2 è rimandato a una tranche separata con route dedicata).
- Scala: 12/13/14 (base)/16/20/24/30 px; pesi 400/500/600; altezza riga 1.55 (prosa), 1.5 (codice).

### 3.3 Spaziatura e raggi

- Scala spaziatura: `4, 8, 12, 16, 20, 24, 32, 40, 48, 64` px (`--oi-space-1..10`).
- Raggi: `--oi-radius-sm: 6px`, `md: 8px`, `lg: 12px`, `xl: 16px`, `full: 999px`.
- Layout a tre aree (spec §2): sidebar 272px (range 264–288), area centrale flessibile, pannello contestuale destro 384px (range 340–480), header 60px (range 56–64), composer dinamico.
- Breakpoint: ≥1440 desktop esteso; 1024–1439 desktop compatto; 768–1023 tablet; <768 mobile; <380 mobile compatto.

### 3.4 Divieti estetici

- Nessuna apparenza da "console tecnica di amministrazione": niente tabelle brute, niente JSON nudo, niente ID RPC come titolo.
- Nessun link blu di default del browser lasciato senza stile.
- Nessuna emoji come icona primaria di navigazione/azione (SVG inline).
- Nessuna ombra pesante, nessun gradiente decorativo, nessun glassmorphism.
- Nessun typewriter artificiale, nessuna animazione che simuli attività o rallenti il testo.
- Nessun stato espresso solo con il colore.
- Nessuna ripetizione del nome "OI" sopra ogni blocco operativo; nessuna grande bolla contenitore per ogni risposta OI.
- Nessuna percentuale inventata, nessun'attività inventata, nessun dato fittizio nel prodotto (le fixture della reference implementation sono DICHIARATE — §6).

## 4. Architettura di navigazione (implementata in `uix-app.js` + `uix-base.css`)

Layout a tre aree + header:

- **Sidebar** 272px con quattro gruppi: OI (Conversazione, Tempo reale, Iniziativa), Spazio di lavoro (Progetti, Assistenti, Pianificazione, Memoria, Strumenti), Recenti (Panoramica + conversazioni recenti), Area inferiore (Quello che vedo, Connessioni, Dispositivi, Registro, Impostazioni; + gated Permessi/WhatsApp).
- **Header** 60px: titolo vista, selettore tema, indicatore connessione.
- **Area centrale** flessibile: conversazione / contenuti; **composer** dinamico in fondo.
- **Pannello contestuale destro** 384px: si apre per artefatti/documenti e dettagli operazione; la conversazione resta a sinistra e il composer resta utilizzabile (spec §9 UI-08).
- **Mobile (<768px)**: sidebar come drawer, header semplificato, composer adattato alla tastiera virtuale, pannello artefatti a schermo intero, bottom sheet per azioni contestuali, touch target ≥44×44px, safe-area support, nessuno scroll orizzontale della pagina.

## 5. Contratto degli stati visuali

Ogni stato operativo deriva da evidenze reali (nessuna sintesi arbitraria). Stati e presentazioni (spec §6.3 UI-05, §12 UI-11, §17 UI-16):

| Stato | Etichetta ordinaria | Icona | Colore semantico |
|---|---|---|---|
| Pianificato | In preparazione | ○ | tertiary |
| In attesa | In attesa | ○ | tertiary |
| In esecuzione | (testo naturale) + indicatore animato discreto | ◌ (spin) | accent |
| Autorizzazione richiesta | Azione utente evidente | chiave | warn |
| Eseguito | Operazione eseguita | ✓ | ok (distinto da Verificato) |
| Verificato | Risultato verificato | ✓ (doppio) | ok (strong) |
| Parziale | Completato in parte | ◑ | warn |
| Negato | Operazione non consentita (+ perché) | ✕ | error |
| Fallito | Operazione non riuscita | ✕ | error |
| Incerto | Risultato da verificare / "Non posso confermare il completamento" | ? | uncertain |
| Annullato | Interrotto | — | tertiary |

Regole di superficie ordinaria (spec §17 UI-16): `(empty reply)`, `(stopped)`, `TypeError: fetch failed`, `cause_budget`, `uncertain_effect`, stack trace e JSON di errore NON compaiono mai sulla superficie ordinaria; restano nella diagnostica autorizzata (livello 3).

Livelli di dettaglio operazione (spec §6.4): 1 ordinario (frase naturale), 2 dettagli (operazione/destinazione relativa/durata/autorizzazione usata/risultato), 3 diagnostica avanzata (solo se l'autorità lo permette; mai token/credenziali/segreti/dati di altre sessioni).

## 6. Dichiarazione dati — reference implementation (spec §23 UI-23)

- I **componenti** della reference implementation sono implementazioni reali e funzionanti (rendering, copy, espansione, drawer, temi, pannello artefatti).
- Il **contenuto conversazionale** delle 4 schermate di riferimento è una **fixture deterministica** (dichiarata autorizzata da spec §23 "fixture deterministiche"): le schermate devono mostrare stati che il runtime produce in condizioni specifiche (autorizzazione, rifiuto, effetto incerto) che non possono essere forzate dall'esterno senza violare la disciplina di governance. Nessun dato viene inventato nel prodotto: le fixture vivono esclusivamente nel file `uix-fixtures.js` della reference implementation e sono etichettate come tali nell'interfaccia stessa (banner "anteprima di riferimento — contenuto deterministico").
- I **suggerimenti contestuali** della schermata 1 (Nuova conversazione) sono derivati dal registro REALE delle capacità (`LOCAL_TOOLS` in `packages/gateway/src/chat.ts:569`), tradotti semanticamente: nessuna attività inventata.
- Le tempistiche mostrate (es. "8,4 s") nelle fixture sono valori deterministici di dimostrazione del componente, dichiarati tali.
- Nessuna alterazione manuale del DOM per le schermate consegnate: la vista provenire dalla implementazione funzionante servita via `/assets/`.

## 7. Contratto per le integrazioni future (Fasi C–E)

- I componenti `uix-*` sono l'UNICA implementazione dei renderer: wizard-chat e mobile dovranno consumarli (rimozione delle duplicazioni `appendRichText`/`bubble`/`addMsg`) — la presente tranche NON tocca quelle superfici (checkpoint visuale prima della propagazione).
- Le traduzioni semantiche tool→frase naturale derivano da metadati centralizzati estendibili (`UIX.toolTranslations` in `uix-chat.js`, allineata alla tabella §6.2 della spec e ai nomi reali in `LOCAL_TOOLS`).
- Nessuna logica di autorizzazione ricostruita nel client: le card di autorizzazione mostrano le decisioni del runtime; i pulsanti comunicano l'intenzione al backend (mai concessioni locali).
- Nessuna modifica al runtime di governance, a vLLM, al backend: questa tranche è esclusivamente frontend (file nuovi sotto `packages/gateway/src/ui/`).
