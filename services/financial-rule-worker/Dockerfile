# financial-rule-worker — outbox post-actions + approval reminders

FROM node:20-alpine AS deps
WORKDIR /repo
COPY package.json package-lock.json* turbo.json ./
COPY packages/shared-config/package.json ./packages/shared-config/
COPY packages/redis/package.json ./packages/redis/
COPY packages/queue/package.json ./packages/queue/
COPY services/financial-rule-worker/package.json ./services/financial-rule-worker/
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
COPY packages/queue ./packages/queue
COPY services/financial-rule-worker ./services/financial-rule-worker

RUN addgroup -S app && adduser -S app -G app && chown -R app:app /repo
USER app

WORKDIR /repo/services/financial-rule-worker
# Two liveness files, both must be fresh: runWorker rewrites WORKER_HEALTH_FILE
# every 30 s (queue), and the outbox loop rewrites LOOP_HEALTH_FILE after every
# batch (worst-case iteration: 45 s deadline + 15 s grace + 30 s backoff).
HEALTHCHECK --interval=60s --timeout=10s --start-period=60s --retries=3 \
  CMD node -e "const fs=require('fs');const ok=f=>Date.now()-fs.statSync(f).mtimeMs<120000;process.exit(ok(process.env.WORKER_HEALTH_FILE||'/tmp/worker-health.json')&&ok(process.env.LOOP_HEALTH_FILE||'/tmp/loop-health.json')?0:1)" || exit 1
CMD ["npx", "tsx", "src/index.ts"]
