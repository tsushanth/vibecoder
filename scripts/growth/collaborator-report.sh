#!/bin/bash
# One command for the before/after numbers (read-only). Run from anywhere with flyctl signed in.
#   scripts/growth/collaborator-report.sh [--from ISO] [--cutover ISO]
# Store ratings are added when PLAY_REPORT_KEY points at the reporting service account file and PLAY_REPORT_BUCKET names the bucket.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
args=""
while [ $# -gt 0 ]; do
  case "$1" in
    --from|--cutover) [[ "${2:-}" =~ ^[0-9TZ:.+-]+$ ]] || { echo "not a date: ${2:-}" >&2; exit 2; }; args="$args $1 $2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
flyctl ssh console -a vibecoder-api -C "node /app/scripts/collaborator-report.mjs --history$args"
if [ -n "${PLAY_REPORT_KEY:-}" ]; then echo; node "$here/play-ratings.mjs" --key "$PLAY_REPORT_KEY" $args
else echo; echo "Store ratings not read: set PLAY_REPORT_KEY (service account file) and PLAY_REPORT_BUCKET."; fi
