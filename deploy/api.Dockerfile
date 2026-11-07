# syntax=docker/dockerfile:1
#
# Control-plane API image (apps/api) for the single-VPS deployment.
#
# Build context is the repository root, because the workspace install needs the
# root package.json, bun.lock and every workspace manifest (including the ones the
# API does not import). `deploy/api.Dockerfile.dockerignore` prunes node_modules,
# dist, .git and the cached tool directories from that context.
#
#   docker compose -f deploy/docker-compose.yml build api
#   docker compose -f deploy/docker-compose.yml run --rm migrate

FROM oven/bun:1.4.4-alpine AS deps
WORKDIR /app

# Manifests first: a source-only change must not invalidate the install layer.
COPY package.json bun.lock ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY apps/desktop/package.json ./apps/desktop/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/design-tokens/package.json ./packages/design-tokens/
COPY packages/runtime/package.json ./packages/runtime/
COPY packages/harness-adapter/package.json ./packages/harness-adapter/
COPY packages/safety/package.json ./packages/safety/
COPY packages/runtime-server/package.json ./packages/runtime-server/
COPY packages/automation/package.json ./packages/automation/

# Only apps/api and its workspace dependencies are needed at runtime. The
# `--filter` install keeps electron, vite and playwright out of this image;
# `--production` also drops the API's test-only dependencies (pglite).
RUN bun install --frozen-lockfile --production --filter @h1bot/api

# ---------------------------------------------------------------------------

FROM oven/bun:1.4.4-alpine AS runtime
WORKDIR /app

# Bun executes TypeScript directly, so there is no compile step: the image runs
# the same files the test suite runs. A `tsc` build would still need the
# workspace install to resolve `@h1bot/contracts`.
COPY --from=deps /app/node_modules ./node_modules
# A filtered install puts the API's own dependencies (pg) under its package, not
# at the root, so that directory is load-bearing too.
COPY --from=deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/bun.lock ./bun.lock
COPY apps/api ./apps/api
COPY packages/contracts ./packages/contracts

# Unprivileged by default: the oven/bun image ships a `bun` user.
USER bun

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787

EXPOSE 8787

# Default is the server; the `migrate` service overrides the command.
CMD ["bun", "apps/api/src/bin/serve.ts"]
