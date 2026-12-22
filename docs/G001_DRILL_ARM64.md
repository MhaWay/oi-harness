# G-R08-OPS — Drill Docker ARM64 sanificato

## Ambiente e immagine
- Data: 2026-12-22 ( drill isolato, directory temporanee).
- Docker client: 28.3.3; Docker server: 29.6.2.
- Architettura: `aarch64` (Linux ARM64).
- Immagine: `node:24.23.0-alpine`, digest `sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54`.
- Porta dedicata: `28881`; container di drill: `g001-drill5-1797941143-2044902`.

## Comandi sanitati
```bash
# Environment: OH_INSTALL_ROOT, OH_DATA_HOME, OH_DATA_DIR, OH_RELEASES_DIR,
# OH_CURRENT, OH_PREVIOUS, OH_CONTAINER, OH_PORT, OH_HEALTH_URL,
# OH_ALLOW_REAL_DEPLOY=1, OH_INSTALL_DEPENDENCIES=1,
# OH_CONTAINER_IMAGE=node:24.23.0-alpine
bash scripts/deploy.sh --apply
# Second apply with induced health failure and rollback URL/attempt overrides
bash scripts/deploy.sh --apply
```
Nessuna credential, token o secret è incluso in questo report.

## Release e esito
- Prima release: `20261222T120543Z-2044911` — `DEPLOY-OK`.
- Release successiva: `20261222T120544Z-2045192` — health failure indotta.
- Rollback: `DEPLOY-ROLLED-BACK previous=/tmp/g001-real-drill5.sK0IUy/install/releases/20261222T120543Z-2044911`.
- `current` al termine: release precedente `20261222T120543Z-2044911`.
- Health response finale: `{"ok":true,"mode":"local","protocol":1,"port":28881,"pid":1,"others":0}`.

## Limiti
Il drill è изолato e usa dati sintetici. Non rappresenta production cutover né validazione dei provider reali. I risultati dinamici sono quelli riportati dall'agente locale; il report è sanificato e riproducibile.
