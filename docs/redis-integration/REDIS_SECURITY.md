# Redis — Security Architecture

Current-state security findings (S-01 … S-05) are recorded in the private, git-ignored audit and summarised in
`REDIS_EXISTING_AUDIT.md` without sensitive detail. This document is the target design and the remediation plan.

## 1. Target controls

| Control | Design |
|---|---|
| Transport | TLS on every production/staging connection (`rediss://`), certificate verification on (Node default). If Redis runs on the VPS (option A), it listens only on the private Docker network, never on a public port |
| Authentication | one ACL user per service; the `default` user has no access |
| Least privilege | command and key/channel scopes per user (below); dangerous commands denied (`FLUSHALL`, `FLUSHDB`, `CONFIG`, `KEYS`, `MONITOR`, `DEBUG`, `SHUTDOWN`, `MODULE`, `ACL`) |
| Environment isolation | separate databases for production, staging and development; separate credentials; key prefix `gatimitra:{env}:v1` as a second line of defence (not a boundary). **Implemented in code:** non-production processes refuse non-local Redis and Postgres hosts unless explicitly allowed; the dev compose provides local Redis/Postgres |
| Secrets | only in server-side env files / secret manager; never in git, CI logs, app bundles, `EXPO_PUBLIC_*` or `NEXT_PUBLIC_*`; never printed (logs show `REDIS_URL set`, not the value) |
| Rotation | per-user passwords rotated on exposure and at least every 6 months; two-password overlap (old + new) during the switch |
| Network | provider allow-list restricted to the VPS address (if the provider supports it) |
| Personal data | no raw phone/email/IP in keys (HMAC with a server key); values hold the minimum needed; customer-scoped keys contain the customer id and are read only after authorising that customer |
| Retention | OTP/rate-limit counters ≤ 24 h; tracking snapshots 15 min after last write; force-assignment state 1 h; dashboard caches ≤ 30 s; queue payloads with personal data (push tokens, notification text) not retained after completion; failed jobs 7 days |
| Account deletion | delete `cust:{id}:*` and session signals; counters expire on their own |
| Mobile apps | never connect to Redis; realtime only through backend-minted, single-use, channel-scoped ws tickets |

## 2. Proposed ACL users

| User | Used by | Keys | Channels | Commands |
|---|---|---|---|---|
| `gm-backend` | backend | `~gatimitra:prod:v1:*` | `&order:*` `&rider:*` `&store:*` `&zone:*` `&config:*` `&inv` | read/write data types, `EVAL`/`EVALSHA` (lock, limiter scripts), `PUBLISH`, `SUBSCRIBE`, `PING`, `INFO` |
| `gm-queue` | payment-worker (+ any active worker), backend producers | BullMQ prefix only | — | the BullMQ command set (incl. scripts, blocking pops, `CLIENT SETNAME`, `INFO`) |
| `gm-ws` | ws-gateway | `~gatimitra:prod:v1:ws:*` | `&order:*` `&rider:*` `&store:*` `&zone:*` | `PSUBSCRIBE`, `SUBSCRIBE`, `SET`, `GET`, `PING` |
| `gm-dashboard` | dashboard | `~gatimitra:prod:v1:dash:*` `~gatimitra:prod:v1:rl:*` | `&order:*` `&rider:*` | read/write strings, counters, `PUBLISH`, `PING` |
| `gm-web-otp` | partnersite, cxsite | `~gatimitra:prod:v1:rl:otp:*` | — | `SET`, `INCR`, `EXPIRE`, `TTL`, `EVALSHA`, `PING` |

## 3. Fail-open / fail-closed decisions

| Function | On Redis failure | Reason |
|---|---|---|
| Read caches | open → Postgres | correctness unaffected; DB load protection via breaker + existing query gate |
| OTP send limits | closed-ish → in-process limits (never unlimited SMS) | billing + abuse safety (behaviour kept from today) |
| API rate limits | in-process limits | same |
| Authorisation, sessions | unchanged — never depends on Redis | Postgres/JWT verification |
| Tick leases | policy `REDIS_LOCK_FALLBACK` (`local` for one instance) | keep the order lifecycle running |
| Payment / order / wallet | unaffected — Postgres idempotency | Redis is never the only guard |
| Realtime | skip publish; clients poll | ephemeral by design |

## 4. Remediation plan (order matters)

1. **R1-01** Create the replacement production database (decision D-1) with TLS and ACL users; separate staging and
   development databases.
2. **R1-02** Put the new per-service credentials in the VPS env files; keep the old URL in a commented line for rollback.
3. **R1-03** Restart services one by one (workers → ws-gateway → backend → web apps); verify connections on the new
   database and zero on the old one.
4. **R1-08** Point every local development env file at the development database; remove production Redis credentials
   from developer machines.
5. Retire the old database's credential (rotate, then delete the database after 7 days without connections).
6. **R8-01** Switch OTP limiter keys to HMAC form (old keys expire within 24 h).

## 4a. Database objects added by Waves 3–4

| Object | Exposure | Controls |
|---|---|---|
| `cache_versions` (0661), `store_menu_versions` (0662) | none to clients | RLS enabled with no policies; all privileges revoked from `PUBLIC`, `anon`, `authenticated` |
| `bump_cache_version()`, `gm_store_menu_changed(bigint[])`, `gm_menu_rows_deleted()`, `gm_menu_row_moved()` | none | `SECURITY DEFINER` with a fixed `search_path` (so every writer role can record a change without rights on the tables); `EXECUTE` revoked from `PUBLIC`, `anon`, `authenticated`; checked by `migration-data-api-guard.test.ts` and `has_function_privilege` |
| `gm_menu_touch_updated_at()` | none | ordinary trigger function (invoker rights), `EXECUTE` revoked as above |

Neither table holds customer data. The menu snapshot holds only rows every customer can already see (no customer
identifiers, prices before customer-specific pricing).

## 4b. Development isolation (2026-12-21)

Development env files for the backend and workers point at local Docker services; production values are kept only
in git-ignored `.env.prod-access.local` files that no loader reads. SMS, push, storage and e-mail credentials are
absent from the development env. Test and benchmark scripts refuse non-local URLs and require the local database
marker table. The website `.env.local` files are not yet isolated (U-05).

## 5. Security tests (see `REDIS_TEST_PLAN.md` §4)

Cross-customer cache access, unauthorised ws subscription, cache poisoning via crafted query strings, rate-limit
bypass with number formatting (`+91`/`0`/spaces — already normalised to the last 10 digits), invalid key characters,
credential leakage in logs/CI output, retention (TTL present on every non-queue key), ACL denial of dangerous commands.
