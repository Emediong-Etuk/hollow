#!/usr/bin/env bash
# Starts scratch Postgres, then replaces itself with the server, running as an ordinary user.
set -euo pipefail
bash scripts/scratch.sh up
exec setpriv --reuid=hollow --regid=hollow --init-groups \
  node --disable-warning=ExperimentalWarning --max-old-space-size=192 src/server/main.ts
