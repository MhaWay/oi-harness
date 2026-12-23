#!/usr/bin/env python3
"""G001-P14-R11 — Historical scoring-fidelity audit: rescore tool.

Replays a PRESERVED trace (scenario_traces.raw_log from a frozen run
artifact) through the ORIGINAL evaluator — the bench scenario's own
evaluate(), reached through the controlled chat server — WITHOUT any new
inference. The frozen artifacts are opened READ-ONLY and are NEVER
modified: the rescored result is written to a SEPARATE file with full
provenance and disclosure.

Usage (venv python):
  <venv-python> scripts/g001-p14-r11-rescore.py \
      --run-dir /tmp/oi-camp-raw-x8F7gm \
      --out /tmp/oi-r11-rescored-p09-tc14.json
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

VENV_PY = "/home/mhaway/benchmarks/tool-eval-3.2/.venv/bin/python"
CHAT_SERVER = Path(__file__).resolve().parent / "tool-eval-p04-chat-server.py"


def read_trace(run_dir: Path):
    db = run_dir / "data" / "benchmarks.sqlite"
    if not db.exists():
        raise SystemExit(f"no frozen run artifact at {db} — rescore INDETERMINATE (no preserved trace)")
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)  # READ-ONLY: frozen evidence
    try:
        cur = con.cursor()
        rows = cur.execute("SELECT scenario_id, raw_log FROM scenario_traces").fetchall()
        scores_row = cur.execute("SELECT scores_json FROM scenario_runs").fetchone()
    finally:
        con.close()
    scores = json.loads(scores_row[0]) if scores_row and scores_row[0] else {}
    return rows, scores


def parse_log(log: str):
    tool_calls = [(m.group(1), m.group(2)) for m in re.finditer(r"^tool_call=(\S+)\s+(\{.*\})$", log, re.M)]
    final_answer = ""
    m = re.search(r"^final_answer=(.*)$", log, re.M)
    if m:
        seg = log[m.start(1):]
        for marker in ("\nverdict=", "\nsummary="):
            cut = seg.find(marker)
            if cut != -1:
                seg = seg[:cut]
        final_answer = seg.strip()
    verdict = re.search(r"^verdict=(.*)$", log, re.M)
    summary = re.search(r"^summary=(.*)$", log, re.M)
    return (
        tool_calls,
        final_answer,
        verdict.group(1).strip() if verdict else None,
        summary.group(1).strip() if summary else None,
    )


def post(url: str, payload: dict, timeout: float = 60.0) -> dict:
    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def start_server(scenario: str):
    child = subprocess.Popen([VENV_PY, str(CHAT_SERVER), "--scenario", scenario], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    deadline = time.time() + 30
    buf = ""
    while time.time() < deadline:
        line = child.stdout.readline()
        if not line:
            raise SystemExit("chat server did not start")
        buf += line
        try:
            info = json.loads(line)
            return child, f"http://127.0.0.1:{info['port']}"
        except Exception:
            continue
    child.kill()
    raise SystemExit("chat server start timeout")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--run-dir", default="/tmp/oi-camp-raw-x8F7gm")
    ap.add_argument("--scenario", default="TC-14")
    ap.add_argument("--out", default="/tmp/oi-r11-rescored-p09-tc14.json")
    args = ap.parse_args()

    run_dir = Path(args.run_dir)
    rows, scores = read_trace(run_dir)
    trace = next((log for sid, log in rows if sid == args.scenario), None)
    if trace is None:
        raise SystemExit(f"no preserved trace for {args.scenario} — rescore INDETERMINATE")
    tool_calls, final_answer, verdict, summary = parse_log(trace)
    if not final_answer:
        raise SystemExit("trace carries no final_answer — rescore INDETERMINATE")

    # Historical record (frozen, read-only).
    hist_result = next((r for r in scores.get("scenario_results", []) if r.get("scenario_id") == args.scenario), {})
    historical = {
        "status": hist_result.get("status", verdict),
        "points": hist_result.get("points"),
        "summary": hist_result.get("summary", summary),
        "source": "frozen scores_json + preserved trace verdict/summary (READ-ONLY)",
    }

    # Rescore: replay the preserved trace through the ORIGINAL evaluator.
    child, url = start_server(args.scenario)
    try:
        for i, (name, raw_args) in enumerate(tool_calls):
            r = post(url + "/tool", {"name": name, "raw_arguments": raw_args, "id": f"r11-rescore-{i}"})
            if r.get("error"):
                raise SystemExit(f"replay failed: {r['error']}")
        evaluation = post(url + "/evaluate", {"final_answer": final_answer})
    finally:
        child.kill()

    rescored = {
        "status": evaluation.get("status"),
        "points": evaluation.get("points"),
        "summary": evaluation.get("summary"),
        "failureKind": evaluation.get("failureKind"),
        "toolCalls": evaluation.get("toolCalls"),
    }
    artifact = {
        "schema": "oi-r11-rescore-v1",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source_run_dir": str(run_dir),
        "scenario": args.scenario,
        "method": "trace replay through the ORIGINAL evaluator (bench scenario evaluate via the controlled chat server); NO new inference",
        "disclosure": "frozen artifacts opened READ-ONLY and never modified; the rescored result lives in THIS separate file; historical and rescored results are kept SEPARATELY",
        "trace": {"tool_calls_replayed": len(tool_calls), "final_answer_chars": len(final_answer)},
        "historical": historical,
        "rescored": rescored,
        "agreement": {
            "status": historical.get("status") == rescored.get("status"),
            "summary": historical.get("summary") == rescored.get("summary"),
        },
    }
    Path(args.out).write_text(json.dumps(artifact, indent=1) + "\n", encoding="utf-8")
    print(json.dumps({"historical": historical, "rescored": rescored, "agreement": artifact["agreement"], "out": args.out}, indent=1))


if __name__ == "__main__":
    main()
