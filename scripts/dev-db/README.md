# Local development database and Redis

Local development and tests use Docker services bound to `127.0.0.1` only:

| Service | Compose service | Host address | Notes |
|---|---|---|---|
| PostgreSQL 17 | `postgres` | `127.0.0.1:5433` (db `gatimitra`, user `gatimitra`, password `dev`) | production major version |
| Redis 8 | `redis` | `127.0.0.1:6380` | `noeviction` (BullMQ requirement); logical DB 9 is reserved for integration tests |

```bash
docker compose -f infra/docker/docker-compose.dev.yml up -d postgres redis
```

The backend and the `@gatimitra/redis` client refuse a non-local database or
Redis outside `NODE_ENV=production`. Do not set `ALLOW_REMOTE_DB_IN_DEV` or
`REDIS_ALLOW_REMOTE_IN_DEV` to get around that.

## Schema

The repository's migrations do not build a database from scratch (they start
at 0002 and several depend on Supabase-managed objects). The local schema is a
**schema-only** copy of production — table/function/trigger/policy definitions,
no rows — loaded on top of `bootstrap.sql` (Supabase roles + extensions) and
followed by `post-load.sql` (the local-only marker table).

1. Take a schema-only dump of the `public` and `auth` schemas with `pg_dump 17`
   (`--schema-only --no-owner --no-privileges --no-publications
   --no-subscriptions -n public -n auth`), using a read-only, deliberately
   loaded production connection. Store it under `private/dev-db/` (git-ignored).
   Never dump data.
2. Load it:

   ```bash
   cat scripts/dev-db/bootstrap.sql private/dev-db/<dump>.sql scripts/dev-db/post-load.sql \
     | docker exec -i gatimitra-dev-postgres-1 psql -U gatimitra -d gatimitra -v ON_ERROR_STOP=0 -q -o /dev/null
   ```

   The only expected error is `schema "public" already exists`.
3. Verify: `select count(*) from public.gm_local_dev_marker` returns 1.

Write-capable test harnesses must check for `public.gm_local_dev_marker` before
their first write; it never exists in production.

## Data

Synthetic data only. Never copy production rows (customers, orders, payments,
addresses, phone numbers) into a local or CI database.

## Side effects

The local backend env has no SMS, push, e-mail or object-storage write
credentials, a placeholder Supabase service key, and Razorpay test keys only.
Production-capable values, where a developer needs them for an approved
production task, live in a separate git-ignored file that no loader reads
automatically.
