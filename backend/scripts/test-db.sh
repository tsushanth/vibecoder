#!/usr/bin/env bash
# Runs the Postgres-backed tests (test/db) against a THROWAWAY local cluster: initdb in a temp directory, TCP on localhost only, a
# free port, removed afterwards. Nothing here touches a real database. Needs the PostgreSQL server binaries (initdb, pg_ctl, psql).
#
# In CI, skip this script and give the tests a database instead (a `postgres:16` service container works):
#   GROWTH_PG_TEST_URL=postgres://postgres:postgres@localhost:5432/postgres node --test test/db
# The tests DROP and recreate the public and auth schemas of whatever database that URL names. Never point it at a real one.
set -euo pipefail
cd "$(dirname "$0")/.."
BIN=""
for d in "$(dirname "$(command -v initdb 2>/dev/null || true)")" /opt/homebrew/opt/postgresql@17/bin /opt/homebrew/opt/postgresql@16/bin /usr/lib/postgresql/16/bin /usr/lib/postgresql/17/bin; do
  if [ -x "$d/initdb" ] && [ -x "$d/pg_ctl" ] && [ -x "$d/postgres" ] && [ -x "$d/psql" ]; then BIN="$d"; break; fi
done
[ -n "$BIN" ] || { echo "PostgreSQL server binaries (initdb, pg_ctl, postgres, psql) not found; set GROWTH_PG_TEST_URL to use an existing test database" >&2; exit 1; }
DIR="$(mktemp -d "${TMPDIR:-/tmp}/growth-pg.XXXXXX")"
PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
cleanup() { "$BIN/pg_ctl" -D "$DIR/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$DIR"; }
trap cleanup EXIT
"$BIN/initdb" -D "$DIR/data" -U postgres --auth=trust >/dev/null
"$BIN/pg_ctl" -D "$DIR/data" -l "$DIR/log" -w -o "-p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=" start >/dev/null
export GROWTH_PG_TEST_URL="postgres://postgres@127.0.0.1:$PORT/postgres"
export PATH="$BIN:$PATH"
node --test --test-force-exit test/db
