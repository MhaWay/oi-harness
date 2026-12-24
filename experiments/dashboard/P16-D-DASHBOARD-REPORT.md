# P16-D — Local OWNER PERMISSION DASHBOARD (WebUI) — Implementation Report

Status: EXPERIMENTAL / OFFLINE. Gated, DEFAULT-DISABLED, reversible. READ-ONLY
projection of host state. `real_platform_validation: NOT_PERFORMED`. Production
stays DISABLED pending review. No real WhatsApp connection; no WhatsApp client
library imported or installed.

This report is technical content only. It contains no internal
agent-coordination details, no community-acquisition or growth strategy, no
commercial planning, no personal procedures, no credentials, and no private
inventory.

## 1. Scope and contract

The dashboard implements the frozen P15-C authority contract
(`experiments/whatsapp/DASHBOARD-PERMISSION-CONTRACT.md`): EXACTLY SEVEN
permission categories mapped onto the frozen authority vocabulary, under SIX
normative rules (§0 of that contract):

1. Conversational access
2. Memory read
3. Memory write
4. Tool access
5. Device control
6. Communications
7. Administration (HOST-GATED)

Normative rules honoured:
- host-verified identity ONLY (a runtime-authenticated principal / host set);
- fail-closed (an absent policy => an explicit refusal with a frozen code,
  never a degrade-to-allow);
- exact rows, no wildcards;
- administration host-gated (an empty host set => NO administration);
- read-only projection (mutations are host-side authenticated operator
  actions, never channel-side claims);
- experimental status confers NO privileges on the frozen E001 official-API
  vertical.

## 2. Files and roles

| File | Role |
|---|---|
| `packages/gateway/src/dashboard-permission-projection.ts` | NEW. Pure TypeScript projection module: the SEVEN category projections, the FOUR configuration templates, the FIVE presentation states, and the SYNTHETIC proof block. Node `--experimental-strip-types` compatible (no enums, no namespaces, no constructor parameter properties). REUSES the frozen vocabulary; NO second IAM / permission store / cognitive runtime. |
| `packages/gateway/src/gateway.ts` | MODIFIED (additive only). `GatewayConfig.p16Dashboard?` config option; resolved ONCE in the constructor into the private field `#p16Dashboard`; at most ONE gated RPC `dashboard.matrix` registered inside `start()` behind `if (this.#p16Dashboard)`. |
| `packages/gateway/src/ui/index.html` | MODIFIED (additive only). A HIDDEN nav button (`id="navDashboard"`, `class="hidden"`) + an empty `<section class="view" id="v-dashboard">`. |
| `packages/gateway/src/ui/app.js` | MODIFIED (additive only). A `views.dashboard` loader rendering the eight sections + four templates + the five-state legend; a gate probe that reveals the nav button ONLY on a successful projection response. |
| `experiments/dashboard/g001-p16-d-permission-projection.test.ts` | NEW. Witness suite (unit): the SEVEN-category matrices, the FOUR templates, the fail-closed guarantees, the FIVE states, the SYNTHETIC block. |
| `experiments/dashboard/g001-p16-d-dashboard-gating.test.ts` | NEW. Witness suite (integration): the gating seam on a REAL Gateway (dynamic port) — gate absent => RPC absent + nav hidden; gate present => projection; administration fail-closed; device fail-closed. |
| `experiments/dashboard/synthetic-fixtures.ts` | NEW. Dedicated SYNTHETIC fixture set (account / conversation / sender), clearly labelled; re-exports the projection module's single source of truth; `real_platform_validation: NOT_PERFORMED`. |
| `scripts/g001-test-manifest.json` | MODIFIED. Both new suites classified (`"path"`, `"isolation":"temp-dir"`, `"portPolicy":"dynamic"`, category, timeoutMs, description). Byte-exact round-trip; suite count 199 -> 201. |

## 3. Projection summary

The projection module encodes the SEVEN categories as PURE functions over the
frozen vocabulary (`evaluateChannelAction`, `derivePrincipal`,
`conversationScope`, `memoryScopeKey`, the frozen `ChannelDenial` codes) and
the AUTH-06 `DispatchGate.revalidate(deviceId, tool)` shape:

- `projectConversationalAccess` — action `chat` under the channel gate.
- `projectMemoryRead` / `projectMemoryWrite` — memory classes requiring a
  declared namespace; a read grant NEVER implies write.
- `projectToolAccess` — one row per standing grant; the AUTH-06 live recheck
  is REQUIRED (an unwired recheck => an explicit refusal, fail closed).
- `projectDeviceControl` — strict: an absent device scope =>
  `device_not_authorized` even when the frozen gate would admit.
- `projectCommunications` — an explicit empty recipient list passes through =>
  `recipient_required_but_absent`.
- `projectAdministration` — HOST-GATED: an empty host set => a single refusal
  `privileged_action_without_applicable_policy`; an operator outside the host
  set => refusal; an absent operator principal fails closed (AUTH-F02, no
  implicit owner fallback).

Every denial carries a FROZEN `ChannelDenial` code. `projectDashboardMatrix`
projects administration ONCE at matrix level and the four templates over a
representative binding; the matrix is marked `experimental: true` and
`realPlatformValidation: "NOT_PERFORMED"`.

## 4. The four configuration templates

| Template | Policy (explicit rows, no wildcards) | Administration |
|---|---|---|
| Proprietario / owner | full host-gated administration + chat/reply + memory read/write + device.status + tool:fs.read/write | host-gated (host set) |
| Collaboratore | scoped: chat/reply + memory READ only (a read grant NEVER implies write) | none |
| Contatto autorizzato | conversation + reply only | none |
| Sconosciuto | EMPTY policy => EVERYTHING refused | none |

No template carries a wildcard entry; an authorized group NEVER compensates for
a missing sender permission.

## 5. The five presentation states (REV-G-001-56 §5)

`derivePermissionState(row, ctx)` is a PURE, deterministic derivation over a
projected row + the wired host availability signals. Precedence:

1. REVOCATI — the row's EXACT host grant entry is absent from the wired LIVE
   grants state (AUTH-06 revocation), or the AUTH-06 recheck refused a revoked
   grant.
2. CAPABILITY TEMPORANEAMENTE INDISPONIBILI — the allowed row rides a device in
   the wired OFFLINE set.
3. SUBORDINATI AD APPROVAZIONE — the allowed tool row rides a device the host
   does NOT mark TRUSTED (the per-invocation approval discipline).
4. EFFETTIVAMENTE DISPONIBILI — the allowed row AND the wired host availability
   signals confirm the underlying capability/resource is present.
5. ASSEGNATI — every remaining row (configuration-decided; an availability
   claim is NEVER made without wired host signals — fail-closed epistemics).

The labels: ASSEGNATI / EFFETTIVAMENTE DISPONIBILI / SUBORDINATI AD
APPROVAZIONE / REVOCATI / CAPABILITY TEMPORANEAMENTE INDISPONIBILI. The gated
WebUI renders a per-row state badge + a legend. NO admin self-assignment
through the channel: administration rows derive from the host-authorized set +
the runtime-authenticated operator ONLY.

## 6. Witness matrix (suite -> proof)

`g001-p16-d-permission-projection` (unit, 55 tests):
- D-P0..D-P1f — the seven categories; every denial carries its frozen code;
  sender-distinctness; an authorized group NEVER compensates for a missing
  sender permission.
- D-P2a..D-P3c — memory read/write; a read grant NEVER implies write; private
  vs group scope keys are structurally distinct.
- D-P4a..D-P4e — tool access; the AUTH-06 live recheck refuses a revoked
  grant; an unwired recheck => explicit refusal; no grant rows => zero allowed
  rows (deny-by-default).
- D-P5a..D-P5d — device control; an absent device scope => refusal.
- D-P6a..D-P6d — communications; recipient whitelist discipline.
- D-P7a..D-P7f — administration host-gated; an empty host set => NO
  administration; an absent operator fails closed (AUTH-F02).
- D-P8a..D-P8e — the four templates; NO wildcard entries.
- D-P9a..D-P9d — the matrix: experimental + NOT_PERFORMED; an empty host set =>
  administrationAvailable FALSE + an explicit refusal row; every denial carries
  a frozen code; an absent policy NEVER yields an allow.
- D-P10, D-P10b — the SYNTHETIC block: labelled SYNTHETIC;
  NOT_PERFORMED; projects the SEVEN categories.
- D-P11a..D-P11j — the FIVE states; the matrix carries states ONLY when a state
  context is wired; the SYNTHETIC block demonstrates ALL FIVE states; NO admin
  self-assignment through the channel.

`g001-p16-d-dashboard-gating` (integration, 9 tests):
- G-D0a — gate ABSENT => `dashboard.matrix` is NOT registered (the router
  refuses "unknown method").
- G-D0b/c/d — structural: the WebUI nav button is HIDDEN by default; the loader
  renders the disabled notice; the RPC registration is gated.
- G-D1a — gate PRESENT => the projection RPC returns the matrix (seven
  categories + four templates + the SYNTHETIC block + the five states).
- G-D1b — gate present + EMPTY host set => administration fail-closed.
- G-D2 — gate present but enabled!==true => INERT (RPC absent).
- G-D4 — `dashboard.matrix` is unmapped in SCOPE_FOR_METHOD => a device caller
  is fail-closed ("*" admin-only).
- G-D5 — the matrix projects the EXISTING grants host state (read-only; never
  mutates the grants store).

## 7. Seam design (gated, reversible)

The seam follows the EXISTING P16-A / P16-B pattern: `GatewayConfig.p16Dashboard`
is resolved ONCE in the Gateway constructor into the private field
`#p16Dashboard` (`enabled === true` => active; absent or enabled!==true => the
gate is INERT). At most ONE additive RPC `dashboard.matrix` is registered inside
`start()` behind `if (this.#p16Dashboard)`. The RPC is a READ-ONLY projection of
the EXISTING grants / policy host state (NO parallel permission store; it never
mutates the grants store). The five-state context is wired from the LIVE host
state (the EXACT grants present, the devices currently OFFLINE, the devices the
host marks TRUSTED). Gate absent => the RPC is not registered (the router
throws "unknown method") and the WebUI nav button stays hidden => the production
baseline is byte-identical.

## 8. No frozen-file modification + baseline preservation

`git diff --name-only <base> <tip>` lists ONLY: the new files
(`experiments/dashboard/*`, `packages/gateway/src/dashboard-permission-projection.ts`)
+ `gateway.ts` + the two UI files + the manifest. The frozen files
(`channel-authority-p14.ts`, `p14-runtime-seam.ts`, `ordis-contracts.ts`,
`packages/core/src/memory.ts`, `docs/G001_CONTRACT_V02.md`, the E001
`plugins/whatsapp/*`, the P15-C contract, `bridge.mjs`,
`session-projection.ts`, and every P16-A/B/C file) are UNCHANGED. The diff is
purely additive (301 insertions, 4 deletions — the four deletions are the
expected additive line-replacements: the import line, the `loadConfig` return
type, the `loadConfig` passthrough, and the `views` map entry). Gate absent =>
no new visible nav button, the RPC is not registered, and the frozen-file diff
is empty.

## 9. Verification (CI counts)

- New suites via the runner: 2/2 passed.
- `experiments/whatsapp/bridge.test.mjs`: 5/5 passed.
- `g001-p15-c-session-projection`: 6/6 passed.
- The three P16-C suites (`g001-p16-c-durability`,
  `g001-p16-c-host-lifecycle`, `g001-p16-c-turn-binding`): 3/3 passed.
- `node --check packages/gateway/src/ui/app.js`: OK.
- FULL CI `--category all` SERIAL: 200/200 passed, exit 0.
- FULL CI `--category all` `--concurrency 4`: 200/200 passed, exit 0 — IDENTICAL
  suite counts (the non-live baseline 198 + the 2 new suites = 200; the single
  `live` suite is excluded from `--category all`).

## 10. Baseline byte-identical proof

Gate absent (the default): the `dashboard.matrix` RPC is NOT registered (the
router refuses "unknown method" — witness G-D0a); the WebUI nav button carries
`class="hidden"` (witness G-D0b) and is revealed ONLY on a successful
projection response (witness G-D0c); the RPC registration is inside the
`if (this.#p16Dashboard)` block (witness G-D0d). The existing views are
untouched (the chat view remains the default). The diff is purely additive, so
the production baseline (gate absent) is byte-identical.

## 11. Scans

- The forbidden vocabulary listed in the task brief (the model-name token and
  the two review-role tokens) does NOT occur anywhere in the committed content:
  0 matches. The pre-existing review-role occurrences in `gateway.ts` (the
  collabChat review feature) are UNCHANGED and lie outside this diff.
- The six forbidden behavioural identifiers listed in the task brief do NOT
  occur in the committed content: 0 matches.

## 12. Manifest round-trip

`scripts/g001-test-manifest.json` round-trips byte-exact via
`json.dumps(obj, indent=2, ensure_ascii=False)` with NO trailing newline. Suite
count 199 -> 201 (the two new suites appended). Both new suites carry
`"path"` (not `"file"`), `"isolation":"temp-dir"`, `"portPolicy":"dynamic"`, a
category, a timeoutMs, and a description.

## 13. Limitations

- `real_platform_validation: NOT_PERFORMED` — no real WhatsApp connection.
- The dashboard is EXPERIMENTAL and confers NO privileges on the frozen E001
  official-API vertical.
- Production stays DISABLED pending review; the gate is DEFAULT-DISABLED and
  reversible; no auto-merge.
- The commit and this report contain technical content only.
