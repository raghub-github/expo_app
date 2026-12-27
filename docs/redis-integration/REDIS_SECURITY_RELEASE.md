# Redis — security release proposal (release group B)

Status (2026-12-21): **proposal**. The code is ready on branch `fix/redis-tls-verified`. Nothing is deployed, no
database was created or bought, and no credential was changed. Current-state findings stay in the private audit;
this document describes the target and the procedure. `REDIS_SECURITY.md` and `REDIS_CAPACITY_PLAN.md`, referred to below, arrive with PR #373.

## 1. What the code release does

Every Redis client in the monorepo builds its TLS settings with one helper. Four copies are kept identical by a test.

| Client | File |
|---|---|
| backend, workers, ws-gateway (cmd / subscriber / BullMQ connections) | `packages/redis/src/client.ts` → `packages/redis/src/tls.ts` |
| dashboard | `dashboard/src/lib/redis.ts` → `dashboard/src/lib/redis-tls.ts` |
| partnersite OTP send guard | `partnersite/src/lib/auth/sms-send-guard.ts` → `partnersite/src/lib/redis-tls.ts` |
| cxsite OTP send guard | `cxsite/lib/server/otpSendGuard.ts` → `cxsite/lib/server/redis-tls.ts` |

| Setting | Effect |
|---|---|
| `redis://…` URL | plaintext. The helper adds nothing, so behaviour is exactly as before this release |
| `rediss://…` URL | TLS 1.2+. The certificate chain and host name are always verified. No setting turns verification off, and an explicit `rejectUnauthorized: true` also overrides `NODE_TLS_REJECT_UNAUTHORIZED=0` |
| `REDIS_TLS_CA_FILE` / `REDIS_TLS_CA_PEM` | trust only the provider's CA bundle: a file path, or inline PEM with `\n` escapes. Set at most one |
| `REDIS_TLS_SERVERNAME` | host name to verify when connecting by IP or through an alias |
| `REDIS_TLS_REQUIRED=true` | a `redis://` URL becomes a configuration error. Set this after the cutover so a stale plaintext URL can never be used silently |

**When the configuration is wrong, the client refuses to connect.** This covers an unreadable CA file, a bundle with no
certificate, both CA settings set, or a plaintext URL while TLS is required. The client is not created:
- The backend's cache, lock and limiter helpers take their existing Redis-unavailable paths.
- Workers stop at startup, as they do today when `REDIS_URL` is missing.
- The web OTP guards fall back to their in-process limits; they never become unlimited.
- The error is logged once, without the URL.

**Tests** (`packages/redis/src/tls.unit.test.ts`, 10 cases, all passing locally):
- Option building, and fail-closed handling of each misconfiguration.
- Error messages never contain the password.
- The four copies are identical.
- Real handshakes against a local TLS server signed by a throwaway CA, minted per run with the `openssl` CLI:
  - the configured CA connects;
  - Node's default store refuses;
  - a different CA refuses;
  - a wrong host name refuses with `ERR_TLS_CERT_ALTNAME_INVALID`;
  - `NODE_TLS_REJECT_UNAUTHORIZED=0` still refuses.
- A sabotage run with `rejectUnauthorized: false` fails 3 tests (option, copy and handshake checks).

**Independence.** The release touches only client construction. With today's `redis://` URLs it changes nothing, so it
can merge and deploy before the database switch, and on its own (it does not depend on #373–#376).

## 2. Provider facts (official redis.io pages, read 2026-12-21)

| Topic | Official statement | Source |
|---|---|---|
| TLS availability | "TLS is not available for Free" databases; available on paid Essentials and on Pro | redis.io Redis Cloud TLS docs |
| TLS mode | server authentication by default; mutual TLS (client certificates) optional | same |
| CA bundle | download `redis_ca.pem` from the console. It holds a self-signed Essentials root (deprecated but still in use) **and** the GlobalSign root, and every certificate in it must be trusted | same |
| Access control | role-based access control listed for Essentials | redis.io Redis Cloud plans |
| Essentials paid tiers | 250 MB: 256 connections, 100 GB/month, ~1,000 ops/s · 1 GB: 1,024 / 200 GB / ~2,000 · 2.5 GB: 2,500 / 400 GB / ~4,000 · 5 GB: 5,000 / 800 GB / ~8,000 · 12 GB: 10,000 / 2,000 GB / ~16,000 | redis.io Essentials plan table |
| Free tier | 30 MB, 30 connections, 5 GB/month, ~100 ops/s | same |
| Price | entry paid Essentials tier "Total $5/month"; Pro "from $0.014/hour", $200/month minimum | redis.io pricing |

**Not confirmed. Check these in the console before buying:**
- Mumbai region availability. The supported-regions page did not render its tables for automated reading; the region
  picker in the create-database form is authoritative.
- Prices of the tiers above 250 MB.
- High availability: one page says replication halves the usable dataset; the price calculator FAQ says it roughly
  doubles the price.
- Persistence options and a CIDR allow list on the chosen Essentials tier.
- Whether Essentials accepts custom ACL rules, or only predefined roles.
- Network egress charges. The calculator mentions a new billing structure from June 2026.

## 3. Target configuration (minimum)

| Item | Minimum | Notes |
|---|---|---|
| Plan | paid Essentials, sized from `REDIS_CAPACITY_PLAN.md` | TLS needs a paid plan. Buying is the owner's decision |
| Region | Mumbai if offered, else the nearest Indian/Asian region | measure the round trip from the VPS before cutover (preflight step 2) |
| TLS | on; clients use `rediss://` + `REDIS_TLS_CA_PEM` (or `_FILE`) | the CA bundle is public material, not a secret |
| Users | one per service (`REDIS_SECURITY.md` §2), `default` disabled | **Stage 1:** command scoping and dangerous commands denied, with keys `~*`, because today's keys are not yet prefixed. **Stage 2:** key and channel patterns once `REDIS_KEY_PREFIX` is live |
| Network | allow-list the VPS address if the tier supports it | |
| Persistence | AOF every second, if offered | BullMQ jobs and limiter counters survive a restart; money never depends on Redis |
| Replication | recommended once order volume justifies it | not required for correctness: Postgres stays authoritative |

## 4. Cutover procedure (not executed; needs approval)

Do it in a low-traffic window. Commands never put a password or full URL on the command line. `REDISCLI_AUTH` is
read from a file the operator controls, and nothing prints its value.

**0. Deploy the code release first.** With unchanged `redis://` URLs this is a no-op; confirm the services stay healthy.

**1. Prepare (owner).**
- Create the database and per-service users, and download `redis_ca.pem`.
- Put each service's new values in its env file, keeping the old line commented for rollback:

```
REDIS_URL=rediss://<user>:<password>@<host>:<port>
REDIS_TLS_CA_PEM=<the whole bundle on one line, newlines written as \n>
# REDIS_URL=<old value — rollback only>
```

  Services with Redis: backend, ws-gateway, payment-worker, any other running worker, dashboard, partnersite and
  cxsite. To list the env files that set it: `grep -l '^REDIS_URL=' <env dir>/*` (prints file names only).

**2. Preflight from the VPS host** (not inside an application container):

```
export REDISCLI_AUTH="$(cat <file holding the gm-backend password>)"
docker run --rm -e REDISCLI_AUTH -v <dir with redis_ca.pem>:/ca:ro redis:7-alpine \
  redis-cli --tls --cacert /ca/redis_ca.pem -h <host> -p <port> --user gm-backend PING
docker run --rm -e REDISCLI_AUTH -v <dir with redis_ca.pem>:/ca:ro redis:7-alpine \
  redis-cli --tls --cacert /ca/redis_ca.pem -h <host> -p <port> --user gm-backend --latency -i 1 -c   # Ctrl-C after ~10 s
unset REDISCLI_AUTH
```

Expect `PONG` and a p50 latency in single-digit milliseconds. With no `--cacert`, the same command must fail
verification.

**3. Note the old queues' depth** (read-only, O(1) commands, run with the old credential the same way). For each queue
`q.push.send`, `q.payment.reconcile`, `q.payment.webhook-retry`, `q.referral.reward` and `q.referral.reconcile`:

```
LLEN bull:<queue>:wait      LLEN bull:<queue>:active      ZCARD bull:<queue>:delayed      ZCARD bull:<queue>:prioritized
```

**4. Switch the producers, publishers, limiters and lock holders together.**
- Recreate the backend (all replicas at once, not rolling), ws-gateway, dashboard, partnersite and cxsite with the new
  env.
- New jobs now queue in the new database. Workers still drain the old one.
- Publisher and subscriber move together, so realtime never splits across two databases. Clients that miss an event
  during the restart resync from their snapshot or poll.

**5. Wait for the old queues to drain.**
- Repeat step 3 until `wait`, `active` and `prioritized` are 0.
- `delayed` jobs on the old database are either due soon (wait for them) or are payment/referral reconciles, which the
  Postgres reconcilers also cover.
- Then recreate the workers with the new env. They pick up the jobs queued since step 4.
- Repeatable schedules are registered by the workers at startup, so they reappear in the new database.

**6. Verify.**
- Health endpoints are green, and the logs show no `[redis]` errors.
- The provider console shows connections on the new database. The old database's connection count falls to 0.
- On the new database, `completed` counts rise for the queues that have traffic.
- An order status change reaches an open customer app.

**7. Lock in.**
- Set `REDIS_TLS_REQUIRED=true` in every env file and recreate the services again.
- After 7 days with no connections, rotate the old credential, then delete the old database (owner).

**Rollback** (any step):
- Restore the commented old `REDIS_URL`, and remove `REDIS_TLS_REQUIRED` and `REDIS_TLS_CA_PEM`.
- Recreate in the same order: producers first, then workers once the new database's queues are drained.
- Money, orders and wallets are unaffected either way: Postgres is authoritative, and every Redis use has a fallback.

## 5. What the switch does to state held in Redis

| State | Effect of the switch | Handling |
|---|---|---|
| BullMQ jobs | none lost if step 5 waits for the drain | delayed reconcile jobs are also covered by the Postgres reconcilers |
| Repeatable job schedules | re-created at worker startup | verify in step 6 |
| Pub/Sub | not durable by design | publishers and ws-gateway switch together (step 4); clients resync |
| OTP send counters | reset once | for one window, a phone can get at most one extra allowance on top of the normal caps. Copying the counters would need a key scan of the production database, which is not proposed |
| Locks and leases | old leases vanish | single-run work is guarded by Postgres compare-and-set. Recreating all backend replicas together avoids two holders across databases |
| Caches | cold start | L1 still serves. L2 is off by default (`REDIS_CACHE_ENABLED=false`) |

## 6. Owner decisions

1. Buy a paid Essentials database (size from the capacity plan; TLS is impossible on the free plan) — yes / no.
2. Region (after checking the picker) and whether to enable replication now or later.
3. Approve the code release (PR from `fix/redis-tls-verified`), then the cutover window.
