#!/usr/bin/env bash
# Starts or stops the disposable Postgres that Hollow restores backups into.
# It listens on localhost only and holds nothing worth keeping.
set -euo pipefail
cd "$(dirname "$0")/.."

DIR="${SCRATCH_DIR:-$PWD/.scratch}"
PORT="${SCRATCH_PORT:-54329}"
BIN="${PG_BIN:-}"
if [ -z "$BIN" ]; then
  if [ -x /usr/lib/postgresql/16/bin/initdb ]; then BIN=/usr/lib/postgresql/16/bin
  else BIN="$(dirname "$(command -v initdb || echo /missing/initdb)")"; fi
fi
[ -x "$BIN/initdb" ] || { echo "Postgres 16 server tools not found. Install Postgres 16 or set PG_BIN." >&2; exit 1; }

# Postgres refuses to run as root, so drop to the postgres user. env -i keeps our secrets out of its environment.
run() {
  if [ "$(id -u)" = 0 ]; then setpriv --reuid=postgres --regid=postgres --init-groups env -i PATH="$PATH" LC_ALL=C "$@"
  else env -i PATH="$PATH" LC_ALL=C "$@"; fi
}

case "${1:-up}" in
  up)
    mkdir -p "$DIR"
    if [ "$(id -u)" = 0 ]; then
      # The checkout may sit under a directory the postgres user cannot enter.
      if ! run test -w "$DIR" 2>/dev/null; then chown postgres:postgres "$DIR"; fi
      if ! run test -x "$DIR" 2>/dev/null; then echo "The postgres user cannot reach $DIR. Set SCRATCH_DIR." >&2; exit 1; fi
    fi
    if ! run test -f "$DIR/data/PG_VERSION"; then
      run "$BIN/initdb" -D "$DIR/data" -U postgres --auth=trust --encoding=UTF8 --no-sync >/dev/null
    fi
    if run "$BIN/pg_ctl" -D "$DIR/data" status >/dev/null 2>&1; then echo "Scratch Postgres already running on port $PORT"; exit 0; fi
    # Small settings: the whole app is meant to fit in about 512 MB. No fsync, because nothing here must survive.
    run "$BIN/pg_ctl" -D "$DIR/data" -l "$DIR/log" -w -t 30 start -o "-p $PORT -c listen_addresses=127.0.0.1 \
-c unix_socket_directories='' -c shared_buffers=32MB -c work_mem=4MB -c maintenance_work_mem=16MB -c max_connections=20 \
-c max_wal_size=64MB -c min_wal_size=32MB -c wal_level=minimal -c max_wal_senders=0 -c fsync=off -c synchronous_commit=off \
-c full_page_writes=off -c autovacuum=off -c jit=off -c max_parallel_workers=0 -c max_worker_processes=2" >/dev/null
    echo "Scratch Postgres running on 127.0.0.1:$PORT" ;;
  down) run "$BIN/pg_ctl" -D "$DIR/data" -m fast -w stop ;;
  *) echo "usage: scratch.sh up|down" >&2; exit 2 ;;
esac
