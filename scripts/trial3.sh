#!/usr/bin/env bash
# The third trial before the night, run by the operator. Every step runs, and the whole output is kept.
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
mkdir -p runs || exit 1

# One "name<TAB>exit code" line per step, for scripts/night-decide.mjs.
results="runs/trial3-results.tsv"
: > "$results" || exit 1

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
  printf '%s\t%s\n' "$name" "$code" >> "$results"
  if [[ $code -ne 0 ]]; then
    failed=1
  fi
}

shift_one() {
  local parcel="$1"
  node src/shift.mjs --only "$parcel" --looks 1 --cap 1
}

trial() {
  step "git push" git push origin main
  step "preflight" npm run preflight
  step "inspectorcheck" npm run inspectorcheck
  local inspector=${codes[${#codes[@]}-1]}
  if [[ $inspector -eq 0 ]]; then
    step "opencheck es-toolkit" npm run opencheck -- --only toss/es-toolkit
    step "shift pk-104" shift_one pk-104
    step "shift marked-4359" shift_one marked-4359
  else
    echo "stopped: inspectorcheck failed"
    failed=1
  fi

  echo "== summary"
  local i
  for i in "${!names[@]}"; do
    echo "${names[$i]}: exit ${codes[$i]}"
  done
  return "$failed"
}

trial 2>&1 | tee runs/trial3.txt
exit "${PIPESTATUS[0]}"
