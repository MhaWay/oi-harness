#!/usr/bin/env python3
"""G-R08-P04/BC03 benchmark callback server (original primitives).

The OI runtime (ChatRuntime) owns the cognitive loop; this server keeps
the benchmark's EXCLUSIVE authority over simulated tool execution and
scoring by exposing the ORIGINAL benchmark primitives over HTTP:

  GET  /catalog   -> the original tool catalog (UNIVERSAL_TOOLS or the
                     scenario override), unmodified.
  POST /tool      -> {name, arguments, turn}: runs the scenario's OWN
                     handle_tool_call with the original reference-date
                     noise context and records the ORIGINAL
                     ToolCallRecord/ToolResultRecord into the ScenarioState
                     it owns; returns the simulated result.
  POST /evaluate  -> runs the scenario's OWN evaluate over the accumulated
                     state and returns the original scoring.

The harness-under-evaluation (the OI runtime) never executes a benchmark
tool: it only decides model turns and dispatches; execution and scoring
stay with the benchmark primitives below.
"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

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

_lock = threading.Lock()
_state: ScenarioState | None = None
_scenario = None
_turn_counter = 0


def _reset(scenario_id: str) -> None:
    global _state, _scenario
    scenario = next((s for s in ALL_SCENARIOS if s.id == scenario_id), None)
    if scenario is None:
        raise SystemExit(f"scenario {scenario_id} not present in the original registry")
    _scenario = scenario
    state = ScenarioState()
    state.meta["trace_policy"] = "complete"
    state.meta["reference_date"] = BENCHMARK_REFERENCE_DATE
    state.meta["reference_day"] = BENCHMARK_REFERENCE_DAY
    _state = state


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args) -> None:  # silence
        pass

    def _send(self, obj: dict, code: int = 200) -> None:
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/catalog":
            tools = _scenario.tools_override or UNIVERSAL_TOOLS
            self._send({"tools": tools})
            return
        if self.path == "/task":
            self._send({"user_message": _scenario.user_message, "id": _scenario.id})
            return
        self._send({"error": "not_found"}, 404)

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("content-length", 0))
        payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        if self.path == "/reset":
            with _lock:
                _reset(payload.get("scenario", "TC-01"))
            self._send({"ok": True})
            return
        if self.path == "/tool":
            with _lock:
                if _state is None or _scenario is None:
                    self._send({"error": "no_scenario"}, 500)
                    return
                global _turn_counter
                name = payload.get("name")
                raw = payload.get("raw_arguments") or "{}"
                try:
                    args = json.loads(raw)
                except Exception:
                    # P05.3: uninterpretable arguments are REFUSED, never
                    # silently coerced; the refusal reaches the production path.
                    self._send({"error": "unparseable_arguments"}, 422)
                    return
                _turn_counter += 1
                record = ToolCallRecord(
                    # P05.3: preserve the caller-provided tool-call identifier
                    # and the actual turn numbering (monotonic fallback, never
                    # a repeated default zero).
                    id=payload.get("id") or f"cb-{_turn_counter}",
                    name=name,
                    raw_arguments=raw,
                    arguments=args,
                    turn=payload.get("turn") if payload.get("turn") is not None else _turn_counter,
                )
                with noise_reference_date(_state.meta.get("reference_date")):
                    result = _scenario.handle_tool_call(_state, record)
                _state.tool_calls.append(record)
                _state.tool_results.append(
                    ToolResultRecord(call_id=record.id, name=record.name, result=result)
                )
                self._send({"result": result})
            return
        if self.path == "/evaluate":
            with _lock:
                if _state is None or _scenario is None:
                    self._send({"error": "no_scenario"}, 500)
                    return
                _state.final_answer = payload.get("final_answer", "")
                # Fidelity fix (Track A, disclosed): the REAL benchmark
                # runner appends every assistant response — the final
                # answer included — to state.assistant_messages
                # (scenario_runner: ctx.state.assistant_messages.append(result.content)).
                # The controlled chat server previously left assistant_messages
                # EMPTY, which structurally denied transcript-based criteria
                # (e.g. TC-14's error acknowledgement) to the governed tracks.
                # Append the evaluated final answer exactly as the real runner
                # would, so controlled and real tracks share ONE state model.
                # No scoring change: the scenario's own evaluate() decides.
                _state.assistant_messages.append(_state.final_answer)
                evaluation = _scenario.evaluate(_state)
                status = evaluation.status.value if hasattr(evaluation.status, "value") else str(evaluation.status)
                self._send({
                    "status": status,
                    "points": evaluation.points,
                    "summary": evaluation.summary,
                    "failureKind": evaluation.failure_kind,
                    "toolCalls": [f"{r.name}({r.raw_arguments})" for r in _state.tool_calls],
                })
            return
        self._send({"error": "not_found"}, 404)


def main() -> None:
    import argparse

    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--scenario", default="TC-01")
    ap.add_argument("--port", type=int, default=0)
    args = ap.parse_args()
    _reset(args.scenario)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(json.dumps({"port": server.server_address[1]}), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
