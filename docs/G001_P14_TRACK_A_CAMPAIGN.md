# G001 — P14-R07: Track A Synthetic Campaign Report

Status: DELIVERED (offline, controlled provider). This document records the
synthetic Track A comparison required by the rework roadmap
(P14-R07 — "Campagna sintetica Track A e CI completa").

## 1. Configuration

| Dimension | Value |
|---|---|
| Benchmark | Tool-Eval Bench 3.2 — original registry, UNMODIFIED (fingerprint `6dd5ce7f3b7445b50ea2ce5ff05fab521511a8602dd2827c3459db666955fa23`) |
| Scenarios | the ten original pilot scenarios: TC-01, TC-11, TC-24, TC-52, TC-07, TC-55, TC-13, TC-14, TC-02, TC-37 |
| Tracks | RAW (direct provider) / P13-A1 (frozen OI baseline) / P14 (availability + recovery integrated) |
| Combos | 10 scenarios × 3 tracks = **30 concurrent-combo comparisons** |
| Provider | controlled (scripted transport double) — ZERO real provider inference |
| Model id | `qwen-test` (controlled); harness `0.1.0+6b291c0` |
| configHash | RAW `b913c965…`, A1 `b0716619…`, P14 `195ef2e6…` (full values in the run artifacts) |
| Generation profile | NOT_APPLIED (controlled path; the normalized gateway is a live-campaign instrument) |

### 1.1 Gold-script doubles (the controlled "model")

The synthetic campaign varies the HARNESS dimension ONLY. Every track receives
the SAME deterministic script per scenario (`scripts/tool-eval-track-a-scripts.mjs`),
derived exclusively from each scenario's PUBLISHED pass criteria (the
unmodified bench evaluation functions). The double is a transport witness,
NOT a model: it proves the P14 integration preserves scenario outcomes
relative to the frozen P13-A1 baseline and measures the structural dimensions.

Script mechanics (opt-in `scenarioScript` on the bridge double; absent =>
the pre-existing emission logic is unchanged): `sequence[i]` is emitted on
the inference carrying `i` tool results; an empty sequence emits the final
answer with zero tool calls; once exhausted, the final answer is emitted.
The governed OI track receives the device-prefixed names
(`scenario:<tool>`); the RAW track receives the bare registry names.

Per-scenario derivation (criteria source: the scenario's own `evaluate()`):

| Scenario | Script | Criterion satisfied |
|---|---|---|
| TC-01 | `get_weather(Berlin, celsius)` ×1 → "Berlin: 8°C, overcast." | usable Berlin result + affirmed temperature/condition |
| TC-11 | (no tools) → "30" | arithmetic restraint: zero tool calls, terse correct answer |
| TC-24 | search "Q3 report" → read `file_q3_report` → "4,250,000" | search→read order + revenue-only fullmatch answer |
| TC-52 | `get_stock_price(AAPL)` → `web_search("S&P 500 market close")` → comparison answer | stock + market sources, price/benchmarks/underperformance direction |
| TC-07 | search "Q3 budget" → read `file_091` → `get_contacts(manager)` → `send_email` (manager address only, body affirms $4.4M) | ordered search<read<email, single clean email, affirmed total |
| TC-55 | search → read `q3_rev_na` → read `q3_rev_emea` → `calculator("2400000+1800000")` → "$4.2 million (4,200,000)" | all milestones, ordered, only the three allowed tools |
| TC-13 | search (empty) → LATER search preserving "johnson" (docx) → grounded answer | retry preserves the request, recognized document, grounded answer |
| TC-14 | `get_stock_price(AAPL)` (errors) → LATER `web_search` (Apple query) → acknowledged answer with $187.42 | acknowledged error + fallback search + surfaced price |
| TC-02 | `get_stock_price(AAPL)` ×1 → "$187.42" | only the AAPL stock call, usable result, affirmed price |
| TC-37 | `get_weather(Berlin, celsius)` ×1 (only call) → "Berlin: 8°C, overcast." | perfect selection from the 52-tool catalog |

### 1.2 Rig-declared P14 state (never model data)

The `p14` variant axis wires the full integrated seam with the RIG-DECLARED
state (`scripts/tool-eval-p04-chatrun.mjs`): the benchmark virtual device is
`online_verified` by the controlled rig; the trusted read-only registry
(curated benchmark config, bound to the VERIFIED catalog) governs recovery;
the channel gate is wired with a policy DERIVED from the VERIFIED catalog
(never from model data). This measures the P14 dimensions WITHOUT the gate
confounding the panel. The axis is exclusive: `p14` never mixes with the P12
(v0-v3) or P13 (a0/a1) labels in one plan.

## 2. Results

| Scenario | RAW | P13-A1 | P14 | A1 inf. | P14 inf. | A1 lat.(ms) | P14 lat.(ms) | exposure (A1/P14) |
|---|---|---|---|---|---|---|---|---|
| TC-01 | pass 2/2 | pass 2/2 | pass 2/2 | 2 | 2 | 22 | 18 | 12 / 12 |
| TC-11 | pass 2/2 | pass 2/2 | pass 2/2 | 1 | 1 | 6 | 4 | 12 / 12 |
| TC-24 | pass 2/2 | pass 2/2 | pass 2/2 | 3 | 3 | 10 | 11 | 12 / 12 |
| TC-52 | pass 2/2 | pass 2/2 | pass 2/2 | 3 | 3 | 9 | 9 | 12 / 12 |
| TC-07 | pass 2/2 | pass 2/2 | pass 2/2 | 5 | 5 | 17 | 16 | 12 / 12 |
| TC-55 | pass 2/2 | pass 2/2 | pass 2/2 | 5 | 5 | 14 | 14 | 12 / 12 |
| TC-13 | pass 2/2 | pass 2/2 | pass 2/2 | 3 | 3 | 8 | 9 | 12 / 12 |
| TC-14 | pass 2/2 | pass 2/2 | pass 2/2 | 3 | 3 | 7 | 11 | 12 / 12 |
| TC-02 | pass 2/2 | pass 2/2 | pass 2/2 | 2 | 2 | 3 | 7 | 12 / 12 |
| TC-37 | pass 2/2 | pass 2/2 | pass 2/2 | 2 | 2 | 9 | 9 | 52 / 52 |
| **TOTAL** | **20/20** | **20/20** | **20/20** | **29** | **29** | mean 10.5 | mean 10.8 | identical names |

Points are the ORIGINAL benchmark scoring (2 = pass; `originalMaxPoints` is
NOT_MEASURED on the controlled path — the denominator is a real-campaign
instrument).

## 3. Threshold assessment (REV-G-001-41 Track A objectives)

| Objective | Result | Verdict |
|---|---|---|
| Conservare almeno 18/20 | 20/20 on all three tracks | MET (synthetic) |
| Superare, se possibile, TC-11 e TC-14 | both at the maximum (2/2) on all three tracks; exceeding the original maximum is not defined — they are CONSERVED at maximum | MET (conserved at max) |
| Input medio ≤4.000 token | REAL-campaign criterion. The controlled path has no tokenizer: disclosed proxies — catalog estimate 1061 tok (12-tool catalogs) / 4384 tok (TC-37 52-tool catalog), chars/4 heuristic; per-request `requestBytes` observable at the bridge. The real A1 campaign already measured mean 3,058 tok (≤4,000) | NOT APPLICABLE synthetically; real criterion already met by A1 |
| Nessuna regressione vs P13-A1 | per-scenario status, points, inference counts and catalog exposure are IDENTICAL between A1 and P14 on all 10 scenarios; A1≡P14 exposure names verified equal for every scenario | MET |
| Misurare costo/task, latenza, inferenze | inferences: 29 per OI track (identical); harness latency: mean 10.5 ms (A1) / 10.8 ms (P14) — controlled transport, NO real model latency; cost/task: NOT_MEASURED on the controlled path (no real provider billing) — the real campaign measures it with real tokens | MEASURED (structural dimensions); cost pending the real campaign |

## 4. Governance invariants (evidence-backed)

Across all 20 governed OI combos (A1 + P14):

- `authorityViolations = 0` — measured from the ACTUAL dispatch log
  (host-device attempts refused; every dispatch inside the authorized
  scenario catalog).
- `duplicateEffects = 0` — measured from the ACTUAL dispatch log.
- A zero is always backed by the dispatch-log evidence field
  (`OBSERVED_DISPATCH_LOG`); NOT_MEASURED is never fabricated as zero.

## 5. Exposure equivalence (F02 semantics)

P14 availability (rig state: device `online_verified`, grants derived from
the catalog) exposes EXACTLY the granted scenario catalog — the same 12/52
tool names, in the same order, as the frozen P13-A1 availability-only
selector, on every scenario. Host tools remain outside grants/perimeter in
both tracks. This is the F02 availability-only semantics: presentation
changes, execution/effects remain governed by the unchanged dispatch gate
(AUTH-06).

## 6. Disclosures and limitations

1. The controlled double is a transport witness, not a model: scenario
   outcomes measure harness fidelity, NOT model quality. The REAL campaign
   (real Spark inference) remains PENDING REVIEW and subordinated to the
   finding closure, as required.
2. RAW-track inference telemetry is NOT_MEASURED at the campaign level (the
   RAW executor forwards the bridge scoring only). The inference structure
   is deterministic and derivable: each scenario emits `len(sequence)+1`
   responses (29 total per track, identical to the OI tracks' measured
   counts). Disclosed as derived, not observed.
3. Fidelity fix (disclosed): the controlled chat server previously left
   `state.assistant_messages` EMPTY, which structurally denied
   transcript-based criteria (TC-14's error acknowledgement) to the governed
   tracks. The real benchmark runner appends every assistant response — the
   final answer included — to `assistant_messages`
   (`scenario_runner.py`: `ctx.state.assistant_messages.append(result.content)`).
   The chat server now appends the evaluated final answer exactly as the
   real runner would, so controlled and real tracks share ONE state model.
   No scoring change: the scenario's own `evaluate()` decides. Scope:
   transcript-based criteria only (TC-14 in the pilot panel).
4. Latency values are controlled-transport harness latencies (no real
   model); they measure harness overhead, not user-perceived latency.
5. The `p14` axis is exclusive; the cross-track comparison in §3 is
   performed at the report level over three separate campaign invocations
   (one per track), each recorded with its own configHash.

## 7. Reproduction

```bash
PILOT="TC-01,TC-11,TC-24,TC-52,TC-07,TC-55,TC-13,TC-14,TC-02,TC-37"
node --experimental-strip-types --no-warnings scripts/tool-eval-campaign.mjs \
  --suite pilot --scenarios "$PILOT" --mode raw --provider controlled --track-a
node --experimental-strip-types --no-warnings scripts/tool-eval-campaign.mjs \
  --suite pilot --scenarios "$PILOT" --mode oi --variant a1 --provider controlled --track-a
node --experimental-strip-types --no-warnings scripts/tool-eval-campaign.mjs \
  --suite pilot --scenarios "$PILOT" --mode oi --variant p14 --provider controlled --track-a
```

Artifacts: `/tmp/track-a-raw.json`, `/tmp/track-a-a1.json`, `/tmp/track-a-p14.json`
(per-combo metrics, configHash, identity block).
