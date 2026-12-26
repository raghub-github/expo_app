# outbox-relay — polls event_outbox → Kafka (or Redis stream fallback).
# Same multi-stage pattern as the other workers.

FROM node:20-alpine AS deps
WORKDIR /repo
COPY package.json package-lock.json* turbo.json ./
COPY packages/shared-config/package.json ./packages/shared-config/
COPY packages/redis/package.json ./packages/redis/
COPY packages/logger/package.json ./packages/logger/
COPY packages/event-contracts/package.json ./packages/event-contracts/
COPY services/outbox-relay/package.json ./services/outbox-relay/
RUN npm ci --workspaces --include-workspace-root --no-audit --no-fund
# U-31: patch postgres.js so a connection dropped inside a transaction returns
# CONNECTION_CLOSED instead of throwing an uncaught TypeError. Its own step (no
# install scripts run); it fails the build on a postgres.js version it does not know.
COPY scripts/patches/apply-postgres-js-patch.mjs ./scripts/patches/apply-postgres-js-patch.mjs
RUN node scripts/patches/apply-postgres-js-patch.mjs

FROM node:20-alpine AS runtime
WORKDIR /repo
ENV NODE_ENV=production
COPY --from=deps /repo/node_modules ./node_modules
COPY package.json turbo.json ./
COPY packages/shared-config ./packages/shared-config
COPY packages/redis ./packages/redis
COPY packages/logger ./packages/logger
COPY packages/event-contracts ./packages/event-contracts
COPY services/outbox-relay ./services/outbox-relay

# @gatimitra/{redis,logger,event-contracts} are consumed via their package.json
# main: dist/index.js. Without these builds the next CMD (`npx tsx src/index.ts`)
# crashes with ERR_MODULE_NOT_FOUND when Node resolves the cross-workspace
# imports. None of the three have @gatimitra/* deps on each other — flat order.
RUN npm run build \
      --workspace=@gatimitra/redis \
      --workspace=@gatimitra/logger \
      --workspace=@gatimitra/event-contracts

RUN addgroup -S app && adduser -S app -G app \
  && chown -R app:app /repo
USER app

WORKDIR /repo/services/outbox-relay
# Healthy while the relay loop keeps iterating: it rewrites LOOP_HEALTH_FILE after
# every batch, success or failure (a database outage alone is not a reason to
# restart). Worst-case iteration: 45 s deadline + 15 s grace + 30 s backoff.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "const s=require('fs').statSync(process.env.LOOP_HEALTH_FILE||'/tmp/loop-health.json');process.exit(Date.now()-s.mtimeMs<120000?0:1)" || exit 1
CMD ["npx", "tsx", "src/index.ts"]
