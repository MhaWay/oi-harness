#!/usr/bin/env bash
# G-S06 local deterministic CI. Live smoke requires an explicit argument.
set -euo pipefail
cd "$(dirname "$0")/.."
run_category() {
  local category="$1"
  node scripts/test-runner.mjs --category "$category" --output "/tmp/g001-ci-$category" --run-id "$category"
}
run_category unit
run_category integration
run_category fault
run_category e2e
if [[ "${1:-}" == "--live" || "${1:-}" == "live" ]]; then
  run_category live
else
  echo "live-smoke skipped: pass --live or live to run it explicitly"
fi
