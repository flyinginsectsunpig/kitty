# Build context: repository root.  docker build -f apps/web/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/money/package.json packages/money/
COPY packages/api-client/package.json packages/api-client/
COPY packages/core/package.json packages/core/
RUN pnpm install --frozen-lockfile --filter web...
COPY contracts/ contracts/
COPY packages/ packages/
COPY apps/web/ apps/web/
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter web build

FROM node:24-alpine AS runtime
# Alpine's security fixes published since the base image was built (openssl, zlib). images.yml rebuilds this stage
# without cache (no-cache-filters: runtime), so each build gets that day's fixes.
RUN apk upgrade --no-cache
# npm ships with the base image but never runs here (the server starts with node): removing it removes its bundled
# dependencies' vulnerabilities too (phase 5c's Trivy gate).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
# Standalone output keeps the monorepo layout: the server lives at apps/web/server.js.
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
