#!/bin/zsh
# Build driver: gives one brief to Tirion, then stores the result JSON (scrubbed) and a ledger line.
# usage: docs/tirion/run.sh <task-id> [model] [timeout-seconds] [record]
set -u
cd "$(dirname "$0")/../.."
export DO_NOT_TRACK=1
task=$1; model=${2:-claude-sonnet-5-6}; limit=${3:-900}; record=${4:-}
raw=$(mktemp -d)/result.json
cmd=(~/.local/bin/tirion --prompt "@docs/tirion/prompts/$task.md" --mode build
  --build-provider-profile anthropic --build-base-model "$model"
  --format result-json --result-file "$raw" --prompt-permission-mode fail-on-ask
  --access workspace --timeout "$limit" --no-memory-auto-save)
[[ -n "${SANDBOX:-}" ]] && cmd+=(--shell-sandbox "$SANDBOX")
if [[ "$record" == record ]]; then
  script -q "$HOME/night-customs-media/$task.typescript" "${cmd[@]}" --verbose >/dev/null
else
  "${cmd[@]}" >/dev/null 2>"${raw%.json}.err"
fi
code=$?
echo "exit $code raw $raw"
node docs/tirion/ledger.mjs "$task" "$model" "$raw" "$code"
