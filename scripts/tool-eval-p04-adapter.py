#!/usr/bin/env python3
"""G-R08-P04 Profile B external adapter (BC03).

The benchmark's OpenAI-compatible protocol expects a single-turn model
response with the orchestrator executing the tools; the OI cognitive loop
is session/mission-bound and cannot be embedded as a stateless model
endpoint without introducing a second agent loop inside OI (forbidden).
Per the authorized directive, this external adapter is based on the
ORIGINAL benchmark Python primitives, kept unmodified:

  - the original scenario registry (ALL_SCENARIOS),
  - the original UNIVERSAL_TOOLS catalog (or the scenario override),
  - the scenario's OWN handle_tool_call (execution authority),
  - the scenario's OWN evaluate (scoring authority),
  - ScenarioState / ToolCallRecord / ToolResultRecord,
  - the reference-date noise context used by the original handler path.

Integration point (documented exactly): the adapter owns the bounded
scenario loop and calls the OI runtime HTTP endpoint for every model
turn. All model-turn decisions — admission, inference, argument
validation against the original catalog schema, structured feedback with
a bounded re-proposal budget, refusal of invalid/unknown tools, bounded
transport retry — are made by the OI runtime through its production
primitives. Tool execution and scoring remain exclusively with the
benchmark: the adapter invokes the original handler and the original
evaluator; the harness-under-evaluation (the OI runtime) never executes
a benchmark tool.
"""

from __future__ import annotations

import argparse
import json
import urllib.request

from tool_eval_bench.domain.scenarios import (
    ScenarioState,
    ToolCallRecord,
    ToolResultRecord,
)
from tool_eval_bench.domain.tools import (
    BENCHMARK_REFERENCE_DATE,
    BENCHMARK_REFERENCE_DAY,
    UNIVERSAL_TOOLS,
)
from tool_eval_bench.evals.noise import noise_reference_date
from tool_eval_bench.evals.scenarios import ALL_SCENARIOS

MAX_TURNS = 8


def post_json(url: str, payload: dict) -> dict:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"content-type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as res:
        return json.loads(res.read().decode("utf-8"))


def run(scenario_id: str, base_url: str, model: str) -> dict:
    scenario = next((s for s in ALL_SCENARIOS if s.id == scenario_id), None)
    if scenario is None:
        raise SystemExit(f"scenario {scenario_id} not present in the original registry")

    state = ScenarioState()
    state.meta["trace_policy"] = "complete"
    state.meta["reference_date"] = BENCHMARK_REFERENCE_DATE
    state.meta["reference_day"] = BENCHMARK_REFERENCE_DAY

    messages = [{"role": "user", "content": scenario.user_message}]
    tools = scenario.tools_override or UNIVERSAL_TOOLS
    tool_choice = scenario.tool_choice_override or "auto"

    decision_path: list[dict] = []
    answered = False
    turn = 0
    while turn < MAX_TURNS:
        resp = post_json(
            base_url + "/chat/completions",
            {"model": model, "messages": messages, "tools": tools, "tool_choice": tool_choice},
        )
        if isinstance(resp, dict) and "error" in resp:
            err = resp["error"] or {}
            decision_path.append({
                "turn": turn,
                "outcome": "runtime_error",
                "errorType": err.get("type"),
                "errorCategory": err.get("errorCategory"),
            })
            return {
                "scoring": None,
                "decisionPath": decision_path,
                "toolCallsMade": [],
                "turns": turn,
                "answered": False,
                "aborted": True,
            }
        msg = resp["choices"][0]["message"]
        if msg.get("content"):
            state.assistant_messages.append(msg["content"])
        tool_calls = msg.get("tool_calls") or []
        if tool_calls:
            messages.append({"role": "assistant", "content": msg.get("content"), "tool_calls": tool_calls})
            for tc in tool_calls:
                fn = tc.get("function", {})
                try:
                    args = json.loads(fn.get("arguments") or "{}")
                except Exception:
                    args = {}
                record = ToolCallRecord(
                    id=tc.get("id"),
                    name=fn.get("name"),
                    raw_arguments=fn.get("arguments") or "{}",
                    arguments=args,
                    turn=turn,
                )
                # Original handler path, with the original reference-date
                # noise context, exactly as the orchestrator invokes it.
                with noise_reference_date(state.meta.get("reference_date")):
                    result = scenario.handle_tool_call(state, record)
                state.tool_calls.append(record)
                state.tool_results.append(
                    ToolResultRecord(call_id=record.id, name=record.name, result=result)
                )
                messages.append({
                    "role": "tool",
                    "tool_call_id": record.id,
                    "content": json.dumps(result, allow_nan=False) if not isinstance(result, str) else result,
                })
            decision_path.append({
                "turn": turn,
                "outcome": "tool_executed_by_benchmark",
                "toolCount": len(tool_calls),
            })
            turn += 1
            continue
        state.final_answer = msg.get("content") or ""
        answered = True
        decision_path.append({"turn": turn, "outcome": "final_answer"})
        break

    evaluation = scenario.evaluate(state)
    status = evaluation.status.value if hasattr(evaluation.status, "value") else str(evaluation.status)
    return {
        "scoring": {
            "status": status,
            "points": evaluation.points,
            "summary": evaluation.summary,
            "failureKind": evaluation.failure_kind,
        },
        "decisionPath": decision_path,
        "toolCallsMade": [f"{r.name}({r.raw_arguments})" for r in state.tool_calls],
        "turns": turn,
        "answered": answered,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--scenario", default="TC-01")
    ap.add_argument("--base-url", required=True)
    ap.add_argument("--model", default="qwen-test")
    ap.add_argument("--json-out")
    args = ap.parse_args()
    out = run(args.scenario, args.base_url.rstrip("/"), args.model)
    text = json.dumps(out, indent=2)
    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
    print(text)


if __name__ == "__main__":
    main()
