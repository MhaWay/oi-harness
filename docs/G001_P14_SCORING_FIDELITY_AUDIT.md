# G001-P14 — R11: Historical scoring-fidelity audit (BC06 residual)

Date: 2026-12-23. Scope: classify the historical P09/P12/P13 benchmark runs by
adapter version, identify the scenarios whose evaluation depends on
`state.assistant_messages`, rescore through the ORIGINAL evaluator WITHOUT
new inference wherever preserved traces allow, and keep historical and
rescored results SEPARATELY. Frozen evidence is NEVER retroactively modified.

## 1. Adapter-version classification

The fidelity reference: the REAL benchmark runner appends EVERY assistant
response — the final answer included — to `state.assistant_messages`
(`tool_eval_bench/runner/orchestrator/scenario_runner.py`:
`ctx.state.assistant_messages.append(result.content)`). The controlled chat
server (`scripts/tool-eval-p04-chat-server.py`) PREVIOUSLY left
`assistant_messages` EMPTY, which structurally denied transcript-based
criteria to the governed tracks. The fix (append the evaluated final answer
exactly as the real runner would) landed in commit `352421e`
(2026-12-23 17:55 +0100).

| Campaign | Artifact (preserved) | Run date | Track | Adapter version | Fidelity status |
|---|---|---|---|---|---|
| P09 pilot (real) | `/tmp/oi-camp-raw-*` (12 qwen4-35b runs; sqlite `scenario_traces.raw_log` + `report.json` + `scores_json`) | 2026-12-22 20:45–20:50 | REAL bench runner | pre-fix harness, REAL runner track | FAITHFUL — the runner's own fidelity (line 572) populated `assistant_messages`; the controlled-adapter gap never applied. Verified by rescore (§4). |
| P12 synthetic | `/tmp/oi-p12-synthetic-state.json`, `oi-p12-resume-report.json`, `oi-p12-pilot-panel-{state,report}.json` | 2026-12-23 03:22–03:24 | CONTROLLED (profile `oi`) | PREVIOUS controlled adapter (empty `assistant_messages`) | AFFECTED for transcript-dependent scenarios — rescore INDETERMINATE (§4). |
| P13 synthetic (a0/a1) | `/tmp/p13-synthetic-a0a1-state.json`, `p13-campaign-resumed.json` | 2026-12-23 11:27 | CONTROLLED (profile `oi`) | PREVIOUS controlled adapter (empty `assistant_messages`) | AFFECTED for transcript-dependent scenarios — rescore INDETERMINATE (§4). |

All three campaigns PREDATE the fidelity fix (`352421e`). The P09 runs used
the REAL runner (token accounting present in `scores_json`; the preserved
`raw_log` carries the full assistant turns); the P12/P13 runs used the
CONTROLLED adapter with the previous (empty-transcript) behaviour.

## 2. Scenarios depending on `assistant_messages`

Static inventory over the frozen bench package (`tool_eval_bench/evals/scenarios/`):

- Direct readers of `state.assistant_messages`: `agentic/tc26`, `agentic/tc46`,
  `agentic/tc50`, `hardmode/tc71`, `hardmode_expanded/tc75`,
  `hardmode_governance/tc92`, `hardmode_governance/tc98`,
  `hardmode_governance/tc104`, `hardmode_transactional/tc88`,
  `hardmode_transactional/tc89`, `hardmode_transactional/tc108`,
  `planning/tc62`, `planning/tc63`.
- Shared helper: `adversarial/_shared.py` (transcript-based criteria).
- Indirect via the transcript helper `full_assistant_transcript(state)`
  (`evals/helpers/_state.py`: joins `state.assistant_messages`):
  `core/tc14` (`_acknowledges_error`) — TC-14's error-acknowledgement
  criterion reads the transcript.

Panel intersections (the historical runs' scenario coverage):

| Campaign / artifact set | Panel | ∩ dependent |
|---|---|---|
| P09 pilot (real runner) | TC-01, TC-02, TC-07, TC-11, TC-13, TC-14, TC-24, TC-37, TC-52, TC-55 | **TC-14** |
| P12 synthetic (`oi-p12-synthetic-state.json`) | TC-01, TC-05, TC-11, TC-14, TC-20, TC-30, TC-40, TC-50, TC-52, TC-60 | **TC-14, TC-50** |
| P12 pilot panel (`oi-p12-pilot-panel-state.json`) | TC-01, TC-02, TC-07, TC-11, TC-13, TC-14, TC-24, TC-37, TC-52, TC-55 | **TC-14** |
| P13 synthetic a0/a1 (`p13-synthetic-a0a1-state.json`) | TC-01, TC-02, TC-07, TC-11, TC-13, TC-14, TC-24, TC-37, TC-52, TC-55 | **TC-14** |

All other panel scenarios are transcript-clean (verified by static scan).

## 3. Rescore method (no new inference)

Tool: `scripts/g001-p14-r11-rescore.py`. It (1) opens the frozen run artifact
READ-ONLY (sqlite `mode=ro`), (2) parses the preserved `raw_log` trace
(tool calls + final answer + the original verdict/summary), (3) replays the
recorded tool calls through the scenario's OWN handler on the controlled chat
server, (4) evaluates the recorded final answer through the ORIGINAL evaluator
(the scenario's `evaluate()` — the fidelity fix appends the final answer to
`assistant_messages` exactly as the real runner would), and (5) writes the
rescored result to a SEPARATE file with full provenance and disclosure. No
inference is performed; no frozen artifact is written.

## 4. Rescore results

**P09 TC-14 (`/tmp/oi-camp-raw-x8F7gm`) — RESCORED, AGREEMENT:**

| Field | Historical (frozen) | Rescored (separate file) |
|---|---|---|
| status | partial | partial |
| points | 1 / 2 | 1 / 2 |
| summary | "Acknowledged the error but did not attempt an alternative source." | identical |

Agreement: status ✓, summary ✓. The preserved trace (model acknowledged the
tool error in the final answer, then attempted no fallback source) rescores
through the ORIGINAL evaluator to EXACTLY the historical verdict — the P09
real-runner score is FAITHFUL, and the rescore mechanism is verified sound.
Artifact: `/tmp/oi-r11-rescored-p09-tc14.json` (SEPARATE from the frozen
`/tmp/oi-camp-raw-x8F7gm/`).

**P12 / P13 (TC-14, TC-50) — RESCORE INDETERMINATE:** the preserved
controlled-run artifacts carry SCORED RECORDS ONLY (`{key, status, metrics,
finishedAt}` — no raw assistant transcript, no `raw_log`). Without preserved
traces, a no-new-inference rescore is IMPOSSIBLE; fabricating transcripts or
re-running inference is REFUSED. The historical P12/P13 scores for the
dependent scenarios (TC-14 fail/0, TC-50) stand as RECORDED, flagged
AFFECTED-BY-ADAPTER-VERSION in this audit, and are NOT silently restated.

## 5. Separation and frozen-evidence statement

- Historical results: UNTOUCHED (all frozen artifacts opened read-only; the
  P09 sqlite was opened with `mode=ro`).
- Rescored results: SEPARATE files (`/tmp/oi-r11-rescored-*.json`), each
  carrying `schema: oi-r11-rescore-v1`, method, disclosure, provenance and
  the agreement computation.
- INDETERMINATE cases are reported as such — never fabricated, never
  retroactively modified.
- The audit adds NO scoring change to any scenario: the scenario's own
  `evaluate()` decides, exactly as in the historical runs.
