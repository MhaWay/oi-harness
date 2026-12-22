# G-001 CONTRACT V02 — Production Readiness & Controlled Cutover

Stato: bozza consolidata per valutazione del contratto; non autorizza implementazione o cutover da sola.
Base: F001_ACCEPTED_FROZEN su `7cc841c`; HEAD corrente `73e5ef1` (dopo `e8f3a93` e `73e5ef1`; predecessor `c86c990`, solo fixture dead-PID). REV-G-001-01: `CONTRACT_ACCEPTED_WITH_BINDING_AMENDMENTS`.

## 1. Obiettivo e valore
Definire l’evidenza minima per un deployment self-hosted ripetibile e recuperabile, riusando le primitive A–F senza modificare i contratti frozen. Il valore per l’utente è ridurre l’incertezza su errori ambientali, validazione reale di canali e dispositivi, deploy, backup/restore, recovery e shutdown, con autorità fail-closed ed effetti non alterati.

## 2. Primitive A–F riutilizzabili
- A — Authority: AuthCtx host-derived, scoped surfaces, grants/AU ceiling, ExecutionContext e toolbroker con separazione grant/approval/invocazione.
- B — Durable mission: MissionJournal, writer/lock/torn-tail, B-003 reconcile/resume, dispatchKey stabile, write-ahead intent e quarantena.
- C — Presence: event log con dedup, wake ledger con proposal distinto da ACT authorized, initiative bounds monotonic e objective runtime con replay refusal.
- D — Ordis: admission idempotente, principal context, delega, supervisione, collaborazione, subscription e delivery con evidence correlata.
- E — Canali: channel binding host-side, pairing namespaced, inbound lifecycle con claim esclusiva e outbound ledger con reservation/dispatch/ack/uncertainty.
- F — Device/ambient: pairing one-time con secret hashed, governedAt, typed authority A→B, causal depth derivata, wake-watch binding e fault injection.
Primitive operative: backup ZIP, instance registry, doctor, shutdown quiescente e deploy script, da validare prima del cutover.

## 3. Stato effettivo del prodotto
Implementato e integrato: gateway, CLI, WebUI/mobile, sessioni, memoria, pairing, grants, scheduler, minion, chat, B-003, Presence/Ordis/devices governed, transport HTTP Telegram, adapter WhatsApp con transport iniettato e companion Android.
Validato da witness nel tree: B-003 central, C central, D real-runtime e D-W08-R, Telegram E-W07 con doubles dichiarati, WhatsApp cross-channel con doubles, F001 independent validation e fault injection. Verifica locale: suite seriale 1285/1285; F001/D-W08 targeted 54/54; D-W04 targeted 19/19.
Sperimentale o incompleto: tranche advanced opt-in non default; Telegram Bot API reale non validato; WhatsApp Cloud API senza prerequisiti ufficiali; Android real device/emulator e funzionalità native incomplete; minion legacy distinto e non governed; provider/voice real end-to-end non validati; WebUI/PWA/browser E2E e test di rete reale mancanti; documenti di stato disallineati.
Runner: package.json include live-smoke senza manifest esplicito delle esclusioni; non è versionata una CI a HEAD; anomalie atomicWrite/process/instance/voice ed E-BC01 fixed-port flake vanno valutate separatamente. Sono debito del runner, non prova di defecti prodotto.

## 4. Confini di autorità, persistenza e recovery
Autorità: host AuthCtx → scoped surfaces → grants/AU ceiling → ExecutionContext → durable hook B-003. Contenuti, identificatori e output del modello non conferiscono autorità; revoca e ceiling sono riesaminati all’esecuzione e al drain. Nessun secondo IAM/runtime.
Persistenza: mission journal per missioni/effetti; event log per eventi/dedup; wake ledger; admission; objective runtime; outbound ledger. Gli store sibling referenziano i missionId by value senza cambiarne gli schema frozen.
Recovery: dopo crash si osserva il journal per missionId; missione presente → adoption by value, mai relaunch; outcome incerto → intervention, mai sostituzione automatica; delivery incerta → nessun resend cieco. Unreadable non equivale ad absent. Shutdown: block admission → stop intake → drain/quiescence → release ownership solo se sicuro. Budget e deadline monotonic; slot release non è budget refund.

## 5. Certificazioni separate
G-CORE: gateway, persistenza, recovery, CLI, WebUI. G-GOVERNED: integra A–F. G-PROVIDER: provider LLM reale, streaming, tool calling. G-DEVICE: node e dispositivo reale. G-TELEGRAM: Bot API reale. G-WHATSAPP: Cloud API reale. G-VOICE: ASR, TTS e interruzione. G-OPS: deploy, backup, restore, rollback, shutdown. G-E2E: flusso integrato operativo.
Stati ammessi: NOT_PERFORMED, BLOCKED, FAILED, PASSED. Ogni certificazione deve identificare commit, configurazione, ambiente, prove e limitazioni. WhatsApp BLOCKED non impedisce la certificazione di un profilo che lo esclude esplicitamente.

## 6. Criteri di accettazione — PROPOSTI
G-AC-01 Baseline: contratto accettato; full suite e isolate run con failure documentate; manifest excluded/flaky; zero conditional skips nuovi.
G-AC-02 Regression: suite A–F green oppure stesse environmental failures già nominate; zero nuove regressioni; independent bypass review.
G-AC-03 Authority negative: forged identity/event, binding unverified/revoked, gruppo/tipo sconosciuto e revoca tra admission ed esecuzione → zero dispatch; nessun ampliamento di grant, ceiling, deadline o budget.
G-AC-04 Crash matrix: crash in ogni finestra event persist → claim → admission → launch → effect → settlement → response. Dopo restart: una sola missione/effetto oppure indeterminate/intervention; mai auto-resume, blind replay o unreadable come absent.
G-AC-05 Delivery: stesso event ritrasmesso → nessuna nuova mission; crash dopo send prima di ack → delivery_uncertain, senza resend automatico; acknowledged solo con transport evidence correlata.
G-AC-06 Real validation: build datate, credential non secrets e dispositivi reali; revoca su socket aperto blocca nuove operazioni. Se manca validazione reale: NOT_PERFORMED/BLOCKED.
G-AC-07 Operatività: backup+restore drill su data dir isolato; restore refused con istanza live/duplicata; deploy health e rollback verificati; duplicate instance rilevata; secret assenti da log/context; TLS/auth verificati.
G-AC-08 Shutdown: injected blocked operation → ownership retained e lock non released; retry solo dopo quiescence; late settlement auditato.
G-AC-09 Central witness: flusso integrato con effetti reali/verificabili, refusal della seconda principal e independent validation; doubles non presented come validazione reale.
G-AC-10 Provider independence: matrice tool call valide/malformed/incomplete, tool inesistenti, argomenti incompatibili, streaming interrotto, timeout/indisponibilità provider, context overflow, ripetizioni/stagnazione, cambio modello tra turni e dopo restart con missione aperta. Il cambio provider non altera autorità, ownership, budget, deadline o identità missione. Benchmark RAW vs OI con task success rate, tool execution correctness, recovery rate, token consumati, latenza end-to-end, numero chiamate, effetti duplicati e violazioni autorità; condizioni comparabili e distinzione tra vantaggio harness e budget inferenza maggiore.

## 7. Vincoli
Frozen contract shapes A–F; nessun secondo IAM, execution kernel, cognitive runtime, message broker o PairingStore. automatic_resume, blind_effect_replay, automatic_legacy_fallback, policy_downgrade, synthetic_success_evidence e new_dependencies sono FORBIDDEN. development_only_opt_in e legacy_default sono preservati; il lavoro governed persistito non è downgradato con opt-in disabilitato. Contenuti esterni, worker e modello sono untrusted data; unknown non è smoothed. Budget/deadline monotonic; slot release non è budget refund. Test su primitive reali con doubles disclosed e independent validation; conditional skips forbidden. production_cutover resta BLOCKED fino a gate separato esplicitamente autorizzato.
