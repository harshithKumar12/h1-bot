# syntax=docker/dockerfile:1
#
# Website image (apps/web): a Bun/Vite build, served as static files by the
# official Caddy image.
#
# Build context is the repository root. The build genuinely needs three things
# outside apps/web:
#   - `packages/contracts/openapi/api.yaml` (scripts/generate-api.ts)
#   - `docs/PRD.md` (scripts/generate-pricing.ts reads the plan table)
#   - `packages/design-tokens` (workspace dependency of the built app)
# `deploy/web.Dockerfile.dockerignore` keeps the rest of the tree out.

FROM oven/bun:1.4.4-alpine AS build
WORKDIR /app

COPY package.json bun.lock ./
COPY apps/web/package.json ./apps/web/
COPY packages/design-tokens/package.json ./packages/design-tokens/
COPY packages/contracts/package.json ./packages/contracts/

RUN bun install --frozen-lockfile --filter @h1bot/web --filter h1bot

COPY apps/web ./apps/web
COPY packages/design-tokens ./packages/design-tokens
COPY packages/contracts ./packages/contracts
# apps/web/tsconfig.json extends this file, and `build` runs `tsc -p tsconfig.json`.
COPY tsconfig.base.json ./tsconfig.base.json
# Needed by the pricing generator; see apps/web/scripts/generate-pricing.ts.
COPY docs/PRD.md ./docs/PRD.md

# Baked in at build time: Vite inlines import.meta.env at bundle time, so this
# cannot be changed with a runtime environment variable.
ARG VITE_API_BASE_URL=/api
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL

RUN bun run --cwd apps/web build

# ---------------------------------------------------------------------------

FROM caddy:2-alpine AS runtime

COPY --from=build /app/apps/web/dist /srv
COPY deploy/web.Caddyfile /etc/caddy/Caddyfile

EXPOSE 8080
