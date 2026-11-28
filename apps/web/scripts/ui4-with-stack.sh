#!/usr/bin/env bash
# Runs one command against a FRESH production stack (fixtures seeded), in the foreground, then stops it.
#   bash apps/web/scripts/ui4-with-stack.sh node apps/web/scripts/ui4-perf.mjs --label after
# Ports 4175 / 54335 (the panels agent used 4173/4176/4180), data in %TEMP%/atlas-ui4w-data.
set -u
cd "$(dirname "$0")/../../.."
export ATLAS_E2E_PORT=${ATLAS_E2E_PORT:-4175} ATLAS_E2E_PG_PORT=${ATLAS_E2E_PG_PORT:-54335}
export ATLAS_E2E_DATA=${ATLAS_E2E_DATA:-${LOCALAPPDATA:-/tmp}/Temp/atlas-ui4w-data}
pnpm exec tsx e2e/start-stack.ts >"$ATLAS_E2E_DATA.log" 2>&1 &
stack=$!
for _ in $(seq 1 90); do curl -s -m 2 "localhost:$ATLAS_E2E_PORT/api/health" | grep -q '"ok":true' && break; sleep 1; done
"$@"
code=$?
kill "$stack" 2>/dev/null
# Windows: the server and Postgres outlive the shell; stop whatever listens on our two ports
for p in "$ATLAS_E2E_PORT" "$ATLAS_E2E_PG_PORT"; do
  for pid in $(netstat -ano | grep -E "[:.]$p .*LISTEN" | awk '{print $NF}' | sort -u); do taskkill //F //PID "$pid" >/dev/null 2>&1; done
done
exit $code
