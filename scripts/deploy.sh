#!/usr/bin/env bash
# G-R07-C: staged deployment with health-gated activation and rollback.
# Default is a read-only dry-run. A real apply requires OH_ALLOW_REAL_DEPLOY=1;
# OH_SIMULATE=1 is an isolated drill and must use temporary OH_* paths.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
MODE=dry-run
ROLLBACK=0
EXPLICIT_APPLY=0
EXPLICIT_DRY=0
for arg in "$@"; do
  case "$arg" in
    --apply) MODE=apply; EXPLICIT_APPLY=1 ;;
    --dry-run) MODE=dry-run; EXPLICIT_DRY=1 ;;
    --rollback)
      ROLLBACK=1
      if [[ "$EXPLICIT_APPLY" -eq 0 && "$EXPLICIT_DRY" -eq 0 ]]; then MODE=apply; fi
      ;;
    -h|--help)
      echo "usage: deploy.sh [--dry-run] [--apply] [--rollback]"
      echo "  --dry-run  print the plan; no filesystem or container mutation"
      echo "  --apply    prepare/activate a release (real apply needs OH_ALLOW_REAL_DEPLOY=1)"
      echo "  --rollback activate and health-check the preserved previous release"
      exit 0
      ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

INSTALL_ROOT=${OH_INSTALL_ROOT:-/opt/o-harness}
DATA_HOME=${OH_DATA_HOME:-/var/lib/o-harness-data-home}
DATA_DIR=${OH_DATA_DIR:-$DATA_HOME/.o-harness}
RELEASES_DIR=${OH_RELEASES_DIR:-$INSTALL_ROOT/releases}
CURRENT=${OH_CURRENT:-$INSTALL_ROOT/current}
PREVIOUS=${OH_PREVIOUS:-$INSTALL_ROOT/previous}
CONTAINER=${OH_CONTAINER:-o-harness}
PORT=${OH_PORT:-18711}
HEALTH_URL=${OH_HEALTH_URL:-http://127.0.0.1:$PORT/health}
SIMULATE=${OH_SIMULATE:-0}
ALLOW_REAL=${OH_ALLOW_REAL_DEPLOY:-0}
RELEASE_DIR=""
RELEASE_ID=""
STAGING_DIR=""
ROLLING_BACK=0
PENDING_FILE="$DATA_DIR/deploy-pending"

cleanup() {
  if [[ -n "$STAGING_DIR" && -d "$STAGING_DIR" ]]; then rm -rf -- "$STAGING_DIR"; fi
}
trap cleanup EXIT

current_target() {
  if [[ -L "$CURRENT" ]]; then readlink "$CURRENT";
  elif [[ -e "$CURRENT" ]]; then readlink -f "$CURRENT";
  else return 1; fi
}
previous_target() {
  if [[ -L "$PREVIOUS" ]]; then readlink "$PREVIOUS";
  elif [[ -e "$PREVIOUS" ]]; then readlink -f "$PREVIOUS";
  else return 1; fi
}

require_apply_authorization() {
  if [[ "$MODE" == dry-run ]]; then return 0; fi
  if [[ "$SIMULATE" == 1 ]]; then
    # A drill must never accidentally write the production installation.
    if [[ "$INSTALL_ROOT" == /opt/o-harness || "$DATA_HOME" == /var/lib/o-harness-data-home ]]; then
      echo "REFUSED: OH_SIMULATE=1 requires isolated OH_INSTALL_ROOT and OH_DATA_HOME paths" >&2
      exit 2
    fi
    return 0
  fi
  if [[ "$ALLOW_REAL" != 1 ]]; then
    echo "REFUSED: real deployment requires OH_ALLOW_REAL_DEPLOY=1; use --dry-run or an isolated OH_SIMULATE=1 drill" >&2
    exit 2
  fi
}

prepare_release() {
  STAGING_DIR=$(mktemp -d "${OH_TMPDIR:-/tmp}/oh-g001-release.XXXXXX")
  RELEASE_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
  RELEASE_DIR="$RELEASES_DIR/$RELEASE_ID"
  mkdir -p "$RELEASES_DIR"
  # Raw tar without -h preserves the repository's load-bearing symlinks.
  tar --exclude=.git --exclude=node_modules --exclude='*/node_modules' -C "$ROOT" -cf - . | tar -xf - -C "$STAGING_DIR"
  for required in package.json pnpm-lock.yaml packages/gateway/src/bin.ts packages/gateway/src/backup.ts; do
    if [[ ! -f "$STAGING_DIR/$required" ]]; then
      echo "PREREQUISITE-FAIL missing $required" >&2
      return 1
    fi
  done
  verify_release || return 1
  mv "$STAGING_DIR" "$RELEASE_DIR"
  STAGING_DIR=""
  echo "STAGED release=$RELEASE_DIR"
}

verify_release() {
  if [[ "$SIMULATE" == 1 ]]; then return 0; fi
  if ! command -v node >/dev/null 2>&1; then
    echo "PREREQUISITE-FAIL Node runtime is required" >&2
    return 1
  fi
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a < 23 || (a === 23 && b < 6)) process.exit(1)' || {
    echo "PREREQUISITE-FAIL Node >=23.6 is required" >&2
    return 1
  }
  if [[ "$(uname -s)" != Linux ]]; then
    echo "PREREQUISITE-FAIL only Linux deployment is authorized" >&2
    return 1
  fi
  if [[ "${OH_INSTALL_DEPENDENCIES:-0}" != 1 ]]; then
    echo "PREREQUISITE-FAIL self-contained release requires OH_INSTALL_DEPENDENCIES=1" >&2
    return 1
  fi
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "PREREQUISITE-FAIL pnpm is required for the frozen dependency install" >&2
    return 1
  fi
  (cd "$STAGING_DIR" && pnpm install --frozen-lockfile --ignore-scripts --prod) || return 1
  if [[ ! -d "$STAGING_DIR/node_modules" ]]; then
    echo "PREREQUISITE-FAIL dependency installation did not produce node_modules" >&2
    return 1
  fi
  echo "RELEASE-VERIFIED node=$(node --version) arch=$(uname -m) image=${OH_CONTAINER_IMAGE:-node:24.23.0-alpine}"
}

activate_release() {
  local target=$1
  local tmp="${CURRENT}.tmp.$$"
  ln -sfn "$target" "$tmp"
  mv -Tf "$tmp" "$CURRENT"
}

preserve_previous() {
  local old
  old=$(current_target) || return 0
  local tmp="${PREVIOUS}.tmp.$$"
  ln -sfn "$old" "$tmp"
  mv -Tf "$tmp" "$PREVIOUS"
  echo "PREVIOUS-PRESERVED release=$old"
}

start_release() {
  if [[ "$SIMULATE" == 1 ]]; then
    if [[ "${OH_SIMULATE_START_FAIL:-0}" == 1 && "$ROLLING_BACK" != 1 ]]; then return 1; fi
    mkdir -p "$DATA_DIR"
    printf 'release=%s\nstate=running\n' "$(current_target)" > "$DATA_DIR/service.state"
    return 0
  fi
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  local image=${OH_CONTAINER_IMAGE:-node:24.23.0-alpine}
  # The image supplies Node; the release supplies its frozen dependencies.
  # Only installation and persistent data are mounted, with no host root/chroot.
  docker run -d --name "$CONTAINER" --restart=unless-stopped --net=host \
    -v "$INSTALL_ROOT:$INSTALL_ROOT" -v "$DATA_HOME:$DATA_HOME" \
    "$image" node --experimental-strip-types --no-warnings \
    "$INSTALL_ROOT/current/packages/gateway/src/bin.ts" --host 0.0.0.0 --port "$PORT" >/dev/null
}

stop_release() {
  if [[ "$SIMULATE" == 1 ]]; then
    if [[ -d "$DATA_DIR" ]]; then printf 'state=stopped\n' > "$DATA_DIR/service.state"; fi
    return 0
  fi
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
}

healthcheck() {
  if [[ "$SIMULATE" == 1 ]]; then
    if [[ "${OH_SIMULATE_HEALTH_FAIL:-0}" == 1 && "$ROLLING_BACK" != 1 ]]; then return 1; fi
    [[ -f "$DATA_DIR/service.state" ]] && grep -q 'state=running' "$DATA_DIR/service.state"
    return
  fi
  local i response attempts sleep_seconds url
  attempts=${OH_HEALTHCHECK_ATTEMPTS:-60}
  sleep_seconds=${OH_HEALTHCHECK_SLEEP:-1}
  url=$HEALTH_URL
  if [[ "$ROLLING_BACK" == 1 && -n "${OH_ROLLBACK_HEALTH_URL:-}" ]]; then url=$OH_ROLLBACK_HEALTH_URL; fi
  if [[ "$ROLLING_BACK" == 1 && -n "${OH_ROLLBACK_HEALTHCHECK_ATTEMPTS:-}" ]]; then attempts=$OH_ROLLBACK_HEALTHCHECK_ATTEMPTS; fi
  if [[ "$ROLLING_BACK" == 1 && -n "${OH_ROLLBACK_HEALTHCHECK_SLEEP:-}" ]]; then sleep_seconds=$OH_ROLLBACK_HEALTHCHECK_SLEEP; fi
  for i in $(seq 1 "$attempts"); do
    response=""
    if command -v curl >/dev/null 2>&1; then
      response=$(curl -s -m 2 "$url" 2>/dev/null || true)
    else
      response=$(docker run --rm --net=host alpine sh -c "wget -q -T3 -O- '$url'" 2>/dev/null || true)
    fi
    if printf '%s' "$response" | grep -q '"ok":true'; then return 0; fi
    sleep "$sleep_seconds"
  done
  if [[ "${OH_DEBUG_HEALTH:-0}" == 1 ]]; then
    echo "HEALTHCHECK-FAIL url=$url attempts=$attempts last_response=$response" >&2
    docker logs "$CONTAINER" 2>&1 | tail -40 || true
  fi
  return 1
}

rollback_to_previous() {
  local old
  if ! old=$(previous_target); then
    echo "ROLLBACK-FAIL no preserved previous release" >&2
    return 1
  fi
  echo "ROLLBACK-START previous=$old"
  stop_release || true
  ROLLING_BACK=1
  activate_release "$old"
  if ! start_release; then
    echo "ROLLBACK-FAIL could not start previous release" >&2
    return 1
  fi
  if healthcheck; then
    ROLLING_BACK=0
    echo "ROLLBACK-OK previous=$old"
    return 0
  fi
  echo "ROLLBACK-FAIL previous release is unhealthy: $old" >&2
  return 1
}

rollback_failed_deploy() {
  local failed=${1:-$RELEASE_DIR}
  stop_release || true
  if previous_target >/dev/null 2>&1; then
    local old
    old=$(previous_target)
    ROLLING_BACK=1
    activate_release "$old"
    if start_release && healthcheck; then
      ROLLING_BACK=0
      rm -f "$PENDING_FILE"
      echo "DEPLOY-ROLLED-BACK previous=$old failedRelease=$failed"
      return 0
    fi
    echo "ROLLBACK-FAIL previous release is unhealthy: $old" >&2
    return 1
  fi
  if [[ -L "$CURRENT" ]]; then rm -f "$CURRENT"; fi
  rm -f "$PENDING_FILE"
  echo "DEPLOY-FAIL no previous release is available; failed release retained at $failed" >&2
  return 1
}

recover_pending_deploy() {
  if [[ "$MODE" == dry-run || ! -f "$PENDING_FILE" ]]; then return 0; fi
  echo "RECOVERY-PENDING pending=$PENDING_FILE"
  stop_release || true
  ROLLING_BACK=1
  if previous_target >/dev/null 2>&1; then
    local old
    old=$(previous_target)
    activate_release "$old"
    if start_release && healthcheck; then
      ROLLING_BACK=0
      rm -f "$PENDING_FILE"
      echo "RECOVERY-OK previous=$old"
      return 0
    fi
  fi
  stop_release || true
  if [[ -L "$CURRENT" ]]; then rm -f "$CURRENT"; fi
  rm -f "$PENDING_FILE"
  echo "RECOVERY-FAIL previous release is unavailable or unhealthy" >&2
  return 1
}

deploy_release() {
  prepare_release || return 1
  preserve_previous
  mkdir -p "$DATA_DIR"
  printf 'release=%s\nprevious=%s\n' "$RELEASE_DIR" "$(previous_target || true)" > "$PENDING_FILE"
  activate_release "$RELEASE_DIR"
  if ! start_release; then
    echo "DEPLOY-FAIL could not start staged release; attempting common rollback" >&2
    rollback_failed_deploy "$RELEASE_DIR" || true
    return 1
  fi
  if healthcheck; then
    rm -f "$PENDING_FILE"
    echo "DEPLOY-OK release=$RELEASE_DIR previous=$(previous_target || true)"
    return 0
  fi
  echo "DEPLOY-FAIL health check failed for $RELEASE_DIR; attempting preserved-release rollback" >&2
  rollback_failed_deploy "$RELEASE_DIR" || true
  return 1
}

require_apply_authorization
if [[ "$MODE" == dry-run ]]; then
  echo "DRY-RUN no mutations"
  echo "root=$ROOT"
  echo "install=$INSTALL_ROOT releases=$RELEASES_DIR current=$CURRENT previous=$PREVIOUS"
  echo "persistentData=$DATA_DIR"
  if [[ "$ROLLBACK" == 1 ]]; then
    echo "action=rollback previous=$(previous_target || echo NONE) health=$HEALTH_URL"
  else
    echo "action=stage-verify-preserve-activate-health-check rollback=previous"
  fi
  exit 0
fi

trap 'trap - ERR INT TERM; if [[ "$MODE" != dry-run && -f "$PENDING_FILE" ]]; then recover_pending_deploy || true; fi; exit 1' ERR INT TERM
if ! recover_pending_deploy; then exit 1; fi
if [[ "$ROLLBACK" == 1 ]]; then
  if rollback_to_previous; then exit 0; else exit 1; fi
fi
if deploy_release; then exit 0; else rc=$?; exit "$rc"; fi
