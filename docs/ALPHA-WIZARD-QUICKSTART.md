# Alpha Wizard Chat — quickstart per i tester

Questa guida rende l'Alpha OI installabile e utilizzabile concretamente:
installare, avviare, completare la configurazione guidata, collegare un
modello e usarlo.

## 1. Prerequisiti

- Node.js >= 23.6 (il type-stripping TS richiede una versione recente).
- pnpm >= 9 (workspace).

Verifica:

```bash
node --version   # >= 23.6
pnpm --version   # >= 9
```

## 2. Installa le dipendenze

```bash
pnpm install
```

## 3. Avvia il gateway

```bash
node packages/cli/src/bin.ts gateway start
```

In alternativa (porta esplicita, sempre in sola ascoltazione locale):

```bash
node packages/cli/src/bin.ts gateway start --port 8710 --host 127.0.0.1
```

Il gateway stampa l'URL locale (ws://127.0.0.1:<porta>) e il percorso del
config. La data-dir predefinita è `~/.o-harness` (config.json + store).

**Accesso remoto:** l'ascolto su tutte le interfacce (`--host 0.0.0.0`) NON
appartiene al percorso ordinario del tester. Richiede una configurazione
dedicata e consapevole (firewall, token robusto, understanding del rischio);
per l'Alpha resta fuori da questa guida.

Ottieni il token admin (per la dashboard / l'accesso diretto):

```bash
node packages/cli/src/bin.ts token
```

## 4. Apri la dashboard e la configurazione guidata

- Dashboard: `http://127.0.0.1:<porta>/` — accedi con il token admin.
- Wizard Chat (configurazione guidata conversazionale): la superficie è
  servita da `http://127.0.0.1:<porta>/wizard`.

Nota: il collegamento dalla sezione Impostazioni della dashboard è in finalizzazione;
nel frattempo la Wizard Chat è raggiungibile all'URL `/wizard` (il token
della dashboard, salvato in localStorage, viene ereditato automaticamente).

## 5. Completa la configurazione (Wizard Chat)

La Wizard Chat è una conversazione guidata (niente form tecnici). Flusso:

1. **Benvenuto** — scrivi il tuo nome.
2. **Obiettivi** — scegli una o più opzioni o scrivile a parole tue.
3. **Profilo** — scegli il profilo di utilizzo.
4. **Modello** — indica dove vive il modello (locale / server / cloud); se
   non lo sai, la chat guidata ti aiuta. Viene raccolto l'endpoint.
5. **Personalizzazione / Permessi** — revisione della configurazione proposta;
   conferma.
6. **Completamento** — applicazione governata (consenso, persistenza,
   revoca) + riavvio governato; poi "Apri la chat".

Ogni modifica viene applicata in modo governato: consenso esplicito,
persistenza versionata (CAS) e revoca. Nessun settaggio generico.

## 6. Collega un modello

Nel passo "Modello" della Wizard Chat fornisci l'endpoint del modello
(OpenAI-compatible). La discovery verifica le capacità (KV cache, ecc.) e
la configurazione viene applicata tramite il percorso governato
(proposta → anteprima → applicazione).

## 7. Usa OI

Dopo il completamento, apri la chat dalla dashboard e usa OI.
Le sessioni sono persistenti; la memoria è governata.

## 8. Risoluzione problemi

- **Porta occupata**: `gateway start --port <altra>`.
- **Token**: `node packages/cli/src/bin.ts token`.
- **Data-dir**: `~/.o-harness` (config.json). Per una data-dir pulita,
  ferma il gateway e rimuovi la directory (i dati saranno persi).
- **Verifica installata**: `curl http://127.0.0.1:<porta>/health` e
  `curl -o /dev/null -w "%{http_code}" http://127.0.0.1:<porta>/wizard`
  (atteso 200).

— Stato Alpha: WC01–WC09 completati; verifica percorso installato E2E
verde (suite 266/266). Branch `feat/oi-alpha-integration`.
