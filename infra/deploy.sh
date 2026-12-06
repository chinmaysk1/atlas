#!/usr/bin/env bash
# Deploys Atlas to the server: tars the repo over SSH, then builds and starts it with docker compose.
# Host details are NOT in this repo. Put them in docs/private/deploy.env (or point ATLAS_DEPLOY_ENV at a file):
#   ATLAS_SSH=user@host          required
#   ATLAS_SSH_KEY=~/.ssh/key     optional
#   SITE_ADDRESS=...             required (bare IP or hostname)
#   SITE_PORT=...                optional HTTPS port (default 443)
#   ACME_CA=... ACME_PROFILE=... optional (staging CA, "shortlived" for IPs)
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE="${ATLAS_DEPLOY_ENV:-docs/private/deploy.env}"
[ -f "$ENV_FILE" ] && . "$ENV_FILE"
: "${ATLAS_SSH:?set ATLAS_SSH in $ENV_FILE}" "${SITE_ADDRESS:?set SITE_ADDRESS in $ENV_FILE}"
SSH_OPTS=(-o StrictHostKeyChecking=accept-new)
[ -n "${ATLAS_SSH_KEY:-}" ] && SSH_OPTS+=(-i "${ATLAS_SSH_KEY/#\~/$HOME}")
remote() { ssh "${SSH_OPTS[@]}" "$ATLAS_SSH" "$@"; }

echo "==> Uploading source"
remote 'mkdir -p ~/atlas'
EXCLUDES=(--exclude=node_modules --exclude=.git --exclude=docs/private --exclude=dist
  --exclude=infra/.env --exclude=.claude --exclude=.work --exclude=test-results --exclude=playwright-report)
tar czf - "${EXCLUDES[@]}" . | remote 'tar xzf - -C ~/atlas'

# Unpacking never deletes, so a file removed from the source would stay on the server and still be built
# (UI6 deleted PlaceCard.tsx; the stale copy broke the image build). Remove source files the upload no longer has.
# Only apps/ packages/ e2e/ infra/ are touched; .env files, node_modules, dist and .work are never removed.
echo "==> Removing files the source no longer has"
tar cf - "${EXCLUDES[@]}" . | tar tf - | grep -v '/$' | sed 's#^\./##' | grep -E '^(apps|packages|e2e|infra)/' \
  | remote 'cat > /tmp/atlas-sent.txt'
remote 'bash -s' <<'REMOTE'
set -euo pipefail
cd ~/atlas
sent=$(wc -l < /tmp/atlas-sent.txt)
if [ "$sent" -lt 100 ]; then echo "  file list has only $sent entries: skipping cleanup"; exit 0; fi
find apps packages e2e infra -type f -not -path '*/node_modules/*' -not -path '*/dist/*' -not -path '*/.work/*' \
  -not -path '*/test-results/*' -not -name '.env' -not -name '.env.*' | LC_ALL=C sort > /tmp/atlas-present.txt
LC_ALL=C sort -u /tmp/atlas-sent.txt | LC_ALL=C comm -23 /tmp/atlas-present.txt - > /tmp/atlas-stale.txt
n=$(wc -l < /tmp/atlas-stale.txt)
if [ "$n" -gt 0 ]; then
  echo "  removing $n stale files:"; head -5 /tmp/atlas-stale.txt | sed 's/^/    /'
  tr '\n' '\0' < /tmp/atlas-stale.txt | xargs -0 rm -f
fi
rm -f /tmp/atlas-sent.txt /tmp/atlas-present.txt /tmp/atlas-stale.txt
REMOTE

echo "==> Configuring"
remote "SITE_ADDRESS='$SITE_ADDRESS' SITE_PORT='${SITE_PORT:-}' ACME_CA='${ACME_CA:-}' ACME_PROFILE='${ACME_PROFILE:-}' bash -s" <<'REMOTE'
set -euo pipefail
cd ~/atlas/infra
# docker compose plugin (user-local) if the host doesn't have it
if ! docker compose version >/dev/null 2>&1; then
  mkdir -p ~/.docker/cli-plugins
  arch=$(uname -m)
  curl -fsSL "https://github.com/docker/compose/releases/download/v2.40.3/docker-compose-linux-$arch" -o ~/.docker/cli-plugins/docker-compose
  chmod +x ~/.docker/cli-plugins/docker-compose
fi
if [ ! -f .env ]; then
  umask 077
  printf 'POSTGRES_PASSWORD=%s\nSESSION_SECRET=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" > .env
fi
set_var() { # upsert KEY=VALUE, or delete the key when VALUE is empty
  grep -v "^$1=" .env > .env.tmp || true
  [ -n "$2" ] && echo "$1=$2" >> .env.tmp
  mv .env.tmp .env; chmod 600 .env
}
# AI mode: the server <-> runner shared secret, made once on the server (never copied back)
grep -q '^RUNNER_ASK_SECRET=.' .env || set_var RUNNER_ASK_SECRET "$(openssl rand -hex 32)"
set_var SITE_ADDRESS "$SITE_ADDRESS"
set_var SITE_PORT "$SITE_PORT"
set_var ACME_CA "$ACME_CA"
set_var ACME_PROFILE "$ACME_PROFILE"
REMOTE

echo "==> Building and starting"
remote 'cd ~/atlas/infra && docker compose -p atlas up -d --build'
# The Caddyfile is a single-file bind mount; tar replaces the file, so recreate caddy to pick it up.
remote 'cd ~/atlas/infra && docker compose -p atlas up -d --force-recreate --no-deps caddy'
remote 'cd ~/atlas/infra && docker compose -p atlas ps'
echo "==> Done. Setup code (first run only) is in the server container: /data/setup-code.txt"
