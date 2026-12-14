# syntax=docker/dockerfile:1.7
#
# Production images for Agendoxa (OPS-01). Build from the repository root:
#
#   docker build -f infra/production/Dockerfile --target api --build-arg GIT_SHA=<sha> .
#   docker build -f infra/production/Dockerfile --target web --build-arg GIT_SHA=<sha> .
#
# `infra/production/bin/build-release.sh` builds both targets from a clean
# export of one commit and tags them with that commit's full SHA.

# Node 24 (see .nvmrc), pinned by digest for reproducible builds.
ARG NODE_IMAGE=node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

FROM ${NODE_IMAGE} AS base
ENV CI=true \
    NEXT_TELEMETRY_DISABLED=1 \
    TURBO_TELEMETRY_DISABLED=1 \
    DO_NOT_TRACK=1
# pnpm version from the root package.json `packageManager` field.
RUN npm install --global pnpm@12.16.1 && npm cache clean --force
WORKDIR /repo

# --- Dependencies: manifests and lockfile only, so source edits keep this layer.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/database/package.json packages/database/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=agendoxa-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store

# --- Build: shared, database, API and web through Turbo (`^build` order).
FROM deps AS build
COPY . .
RUN NEXT_STANDALONE=true pnpm turbo run build \
      --filter=@agendoxa/api --filter=@agendoxa/web --no-daemon

# --- API production dependencies only (no dev tooling in the runtime image).
FROM base AS api-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/database/package.json packages/database/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=agendoxa-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --prod --store-dir /pnpm-store \
      --filter "@agendoxa/api..."

# --- API runtime: NestJS server plus its operational CLIs
#     (db-migrate, demo-tenant, jobs:migrate, agent:provision-checkpoints,
#     operator console, idempotency purge). Runs as the unprivileged `node` user.
FROM ${NODE_IMAGE} AS api
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="agendoxa-api" \
      org.opencontainers.image.source="https://github.com/nanonoir/Agendoxa" \
      org.opencontainers.image.revision="${GIT_SHA}"
ENV NODE_ENV=production \
    PORT=3001 \
    AGENDOXA_RELEASE=${GIT_SHA}
WORKDIR /repo
COPY --from=api-deps --chown=root:root /repo/node_modules ./node_modules
COPY --from=api-deps --chown=root:root /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=api-deps --chown=root:root /repo/packages/database/node_modules ./packages/database/node_modules
COPY --from=api-deps --chown=root:root /repo/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=build --chown=root:root /repo/package.json ./package.json
COPY --from=build --chown=root:root /repo/apps/api/package.json ./apps/api/package.json
COPY --from=build --chown=root:root /repo/apps/api/dist ./apps/api/dist
COPY --from=build --chown=root:root /repo/packages/database/package.json ./packages/database/package.json
COPY --from=build --chown=root:root /repo/packages/database/dist ./packages/database/dist
COPY --from=build --chown=root:root /repo/packages/database/drizzle ./packages/database/drizzle
COPY --from=build --chown=root:root /repo/packages/shared/package.json ./packages/shared/package.json
COPY --from=build --chown=root:root /repo/packages/shared/dist ./packages/shared/dist
COPY --chown=root:root infra/production/runtime/db-migrate.mjs ./apps/api/ops/db-migrate.mjs
COPY --chown=root:root infra/production/runtime/demo-tenant.mjs ./apps/api/ops/demo-tenant.mjs
COPY --chown=root:root infra/production/runtime/evaluation-profile.mjs ./apps/api/ops/evaluation-profile.mjs
WORKDIR /repo/apps/api
USER node
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/health',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/main.js"]

# --- Web runtime: Next.js standalone server.
FROM ${NODE_IMAGE} AS web
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="agendoxa-web" \
      org.opencontainers.image.source="https://github.com/nanonoir/Agendoxa" \
      org.opencontainers.image.revision="${GIT_SHA}"
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    AGENDOXA_RELEASE=${GIT_SHA}
WORKDIR /app
COPY --from=build --chown=root:root /repo/apps/web/.next/standalone ./
COPY --from=build --chown=root:root /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=root:root /repo/apps/web/public ./apps/web/public
WORKDIR /app/apps/web
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]
