# Builds the web app, then runs the server (which also serves the built web app).
FROM node:22-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /app

FROM base AS web-build
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
COPY packages/core/package.json packages/core/
COPY packages/world/ packages/world/
RUN pnpm install --frozen-lockfile --filter @atlas/web...
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/web apps/web
RUN pnpm --filter @atlas/web build

FROM base AS runtime
ENV NODE_ENV=production DATA_DIR=/data WEB_DIST=/app/web-dist PORT=3000
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
COPY packages/core/package.json packages/core/
RUN pnpm install --frozen-lockfile --prod --filter @atlas/server...
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY packages/world/STYLE.md packages/world/STYLE.md
COPY apps/server apps/server
COPY --from=web-build /app/apps/web/dist /app/web-dist
RUN mkdir /data && chown node:node /data
USER node
WORKDIR /app/apps/server
CMD ["node_modules/.bin/tsx", "src/main.ts"]
