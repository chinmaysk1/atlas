# The agent runner: Node 22 + Claude Code CLI + Codex CLI (both have linux-arm64 builds) + ffmpeg and
# poppler-utils (pdftoppm), which the `describe` job uses for video frames and scanned PDFs (arm64 builds in Debian) + the runner,
# which reuses packages/world's kit to build custom models. No ports. State lives in two volumes:
# /state (status file, lock, imports inbox) and /home/node (CLI state: Codex's auth.json in ~/.codex).
FROM node:22-slim
ARG CLAUDE_CODE_VERSION=2.1.332
ARG CODEX_VERSION=0.172.0
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git tzdata ffmpeg poppler-utils \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}" \
  && npm cache clean --force \
  && corepack enable
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/agent-runner/package.json apps/agent-runner/
COPY apps/server/package.json apps/server/
COPY packages/core/package.json packages/core/
COPY packages/world/package.json packages/world/
RUN pnpm install --frozen-lockfile --prod --filter @atlas/agent-runner...
COPY tsconfig.base.json ./
COPY packages/core/src/api packages/core/src/api
# @atlas/core/rules, and what src/api imports from outside its folder
COPY packages/core/src/rules.ts packages/core/src/due.ts packages/core/src/
COPY packages/world/kit packages/world/kit
COPY packages/world/materials.json packages/world/STYLE.md packages/world/CONTRACT.md packages/world/tsconfig.json packages/world/
COPY apps/agent-runner apps/agent-runner
# Run as the host user that owns the Canvas keepalive's cookie file (chmod 600), so the read-only mount is readable
# without loosening its permissions. Set RUNNER_UID/RUNNER_GID in the VM's infra/.env (`id -u`, `id -g`).
ARG RUNNER_UID=1000
ARG RUNNER_GID=1000
RUN if [ "$RUNNER_GID" != "1000" ]; then groupmod -g "$RUNNER_GID" node; fi   && if [ "$RUNNER_UID" != "1000" ]; then usermod -u "$RUNNER_UID" node; fi
RUN rm -rf apps/agent-runner/.work \
  && mkdir -p /state apps/agent-runner/.work /home/node/.codex \
  && chown -R node:node /state apps/agent-runner/.work /home/node \
  && chmod +x apps/agent-runner/bin/*
ENV NODE_ENV=production RUNNER_STATE_DIR=/state CODEX_HOME=/home/node/.codex HOME=/home/node \
  PATH=/app/apps/agent-runner/bin:/pnpm:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
USER node
WORKDIR /app/apps/agent-runner
CMD ["node_modules/.bin/tsx", "src/main.ts", "daemon"]
