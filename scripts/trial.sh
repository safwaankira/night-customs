#!/usr/bin/env bash
# The trial before the night, run by the operator. Every step runs, and the whole output is kept.
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
mkdir -p runs || exit 1

names=()
codes=()
failed=0

step() {
  local name="$1"
  shift
  echo "== ${name}"
  "$@"
  local code=$?
  names+=("$name")
  codes+=("$code")
  if [[ $code -ne 0 ]]; then
    failed=1
  fi
}

# The time is taken when the shift starts, so two shifts never share an id.
shift_one() {
  local parcel="$1"
  local stamp
  stamp="$(date -u +%Y-%m-%d-%H%M%S)" || return 1
  node src/shift.mjs --only "$parcel" --cap 1 --shift-id "trial2-${stamp}-${parcel}"
}

trial() {
  step "git push" git push origin main
  step "preflight" npm run preflight
  step "opencheck" npm run opencheck
  step "shift pk-104" shift_one pk-104
  step "shift cheerio-5645" shift_one cheerio-5645

  echo "== summary"
  local i
  for i in "${!names[@]}"; do
    echo "${names[$i]}: exit ${codes[$i]}"
  done
  return "$failed"
}

trial 2>&1 | tee runs/trial2.txt
exit "${PIPESTATUS[0]}"
