#!/usr/bin/env bash
# Isolated G-R07-C drill. This script never calls Docker or a real health URL.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
TMP=$(mktemp -d "${OH_DRILL_TMPDIR:-/tmp}/oh-g001-drill.XXXXXX")
trap 'rm -rf -- "$TMP"' EXIT
export OH_SIMULATE=1
export OH_INSTALL_ROOT="$TMP/install"
export OH_DATA_HOME="$TMP/data-home"
export OH_DATA_DIR="$OH_DATA_HOME/.o-harness"
CURRENT="$OH_INSTALL_ROOT/current"
RELEASES="$OH_INSTALL_ROOT/releases"

bash "$ROOT/scripts/deploy.sh" --dry-run
bash "$ROOT/scripts/deploy.sh" --apply
FIRST=$(readlink "$CURRENT")
bash "$ROOT/scripts/deploy.sh" --apply
SECOND=$(readlink "$CURRENT")
[[ "$FIRST" != "$SECOND" ]]
bash "$ROOT/scripts/deploy.sh" --rollback
[[ "$(readlink "$CURRENT")" == "$FIRST" ]]

# A failed health check must return non-zero and retain the failed release,
# while current is restored to the preserved release.
set +e
OH_SIMULATE_HEALTH_FAIL=1 bash "$ROOT/scripts/deploy.sh" --apply
FAILED_RC=$?
set -e
[[ "$FAILED_RC" -ne 0 ]]
[[ "$(readlink "$CURRENT")" == "$FIRST" ]]
COUNT=$(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d | wc -l)
[[ "$COUNT" -ge 3 ]]
[[ -f "$OH_DATA_DIR/service.state" ]]
# Start failure must use the same preserved-release rollback path.
set +e
OH_SIMULATE_START_FAIL=1 bash "$ROOT/scripts/deploy.sh" --apply
START_FAILED_RC=$?
set -e
[[ "$START_FAILED_RC" -ne 0 ]]
[[ "$(readlink "$CURRENT")" == "$FIRST" ]]
echo "G001-DEPLOY-DRILL-OK releases=$COUNT current=$CURRENT persistentData=$OH_DATA_DIR"
