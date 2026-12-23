#!/usr/bin/env bash
# The whole night, run by the operator: wait for power, run the trial, and start the shift only when it went well.
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
mkdir -p runs || exit 1

wait_for_power() {
  local told=0 power
  while true; do
    power="$(pmset -g batt)"
    if [[ "$power" == *"AC Power"* ]]; then
      echo "Power: on AC."
      return 0
    fi
    if [[ $told -eq 0 ]]; then
      echo "Please plug in the charger. Waiting; this continues by itself once it is plugged in."
      told=1
    fi
    sleep 10
  done
}

night() {
  wait_for_power
  local since
  since="$(date +%s)" || return 1
  rm -f runs/trial3-results.tsv

  # Its exit code also covers es-toolkit, which is only a warning here, so the decision reads each step's own.
  ./scripts/trial3.sh

  local findings
  if ! findings="$(node scripts/night-decide.mjs "$since")"; then
    echo "NOT STARTED"
    echo "${findings:-the decision could not be made}"
    return 1
  fi
  [[ -n "$findings" ]] && echo "$findings"

  # The charger may have been pulled during the trial.
  wait_for_power
  echo "STARTING THE SHIFT $(date '+%Y-%m-%d %H:%M:%S %Z')"
  # npm run shift is the watchman: after a crash it starts the same shift again.
  caffeinate -i -s npm run shift -- --publish
}

# tee ignores Ctrl-C, so the closing lines of a stopped shift are still kept.
night 2>&1 | tee -i runs/night.txt
exit "${PIPESTATUS[0]}"
