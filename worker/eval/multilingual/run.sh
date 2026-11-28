#!/bin/bash
# Replays prompts of the multilingual set through a model with the exact worker prompts, for one arm.
# The model is called through ML_RUNNER, a command that takes --model <id> --system-file <file> <prompt> and prints the reply
# (no API key is read here). Two calls at a time at most.
#   run.sh <before|after> <work-dir> <id> [<id> ...]      e.g. run.sh after /tmp/ml en-shop hi-shop
# Needs: node build-system.mjs <work-dir>/inputs  first. Writes <work-dir>/<arm>/<id>.txt (the raw reply, one file per prompt).
set -u
: "${ML_RUNNER:?set ML_RUNNER to the command that calls the model}"
arm=${1:?arm}; work=${2:?work dir}; shift 2
mkdir -p "$work/$arm"
model=${ML_MODEL:-claude-haiku-4-5-20251001}
job() {
  id=$1
  out="$work/$arm/$id.txt"
  [ -s "$out" ] && { echo "skip $id (exists)"; return; }
  "$ML_RUNNER" --model "$model" --system-file "$work/inputs/system_$arm.txt" "$(cat "$work/inputs/user_$id.txt")" > "$out.tmp" 2> "$out.err" && mv "$out.tmp" "$out" || echo "FAILED $id (see $out.err)"
  echo "done $arm $id $(wc -c < "$out" 2>/dev/null) bytes"
}
export -f job; export arm work model ML_RUNNER
printf '%s\n' "$@" | xargs -P 2 -I{} bash -c 'job {}'
