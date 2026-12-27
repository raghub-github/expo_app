# Redis Cloud — Production Plan Recommendation

Status: **recommendation only.** Nothing has been purchased, created or changed. Buying a plan, creating databases,
rotating credentials and switching services are owner decisions (U-01, U-02, D6, D7 in `REDIS_DEPLOYMENT_PLAN.md`).
Prices were read from redis.io on 2026-12-22/23 (sources in §9). The price data embedded in the pricing page was last
updated 2026-12-21. Every price must be confirmed in the Redis Cloud console before purchase. Where no official page
gives a price, this document says **not verified**.

Second reading (2026-12-23): a separate read of the visible text of the pricing and calculator pages confirmed
the Essentials headline ("From $0.007/hour", "Total $5/month") and the Pro minimum ("Minimum $200 /month"), but
did not show per-region prices; the Mumbai figures in §3.2 come from the region data embedded in the pricing page.
Treat them as indicative until they are seen in the console for the chosen region.

## 1. Recommendation

Region: **AWS ap-south-1 (Mumbai)**. It is cheaper than GCP asia-south1 (Mumbai) at every Essentials size (§3.2).
Both regions support Essentials and Pro. Before switching production, measure the round trip from the VPS to a test
database in the chosen region (the staging database below can be used). If GCP is clearly faster from the VPS, use
GCP asia-south1 at the GCP prices in §3.2.

| Scale (registered users) | `ops` database (BullMQ, locks, limiter, workflow state, pub/sub) | `cache` database (L2 `getOrLoad`, route cache) | Production cost / month (displayed prices, AWS Mumbai) |
|---|---|---|---|
| **Today (475) and up to ~1,000** | Essentials **250 MB**, single-zone replication, AOF every 1 s, `noeviction` | **none**: keep L2 off; L1 (in-process) only | **$8** (or $9 with persistence, see note) |
| ~10,000 | Essentials 250 MB, as above | Essentials **250 MB**, no replication, no persistence, `allkeys-lru` | $8 + $6 = **$14** (or $15) |
| ~100,000 | Essentials **1 GB**, single-zone replication, AOF every 1 s (bought for network headroom, not memory; 250 MB is enough if throttled location fan-out keeps traffic under ~60 GB/month) | Essentials **1 GB**, no replication (go to 2.5 GB, $38, if measured traffic is above 140 GB/month) | $21 + $19 = **$40** (or $42) |
| ~1,000,000 | **Redis Cloud Pro**, multi-AZ if the console offers it in Mumbai, two databases in one subscription | (same Pro subscription) | Pro Mumbai price **not verified**; Pro minimum **$200/month** (verified). Cheapest verified Essentials fallback: ops 5 GB single-zone $80 + cache 12 GB $181 = **$261**. It fits only with throttled location fan-out and an L1 hit rate of about 85 % or more (§4.7), and it has no multi-zone option in Mumbai. |

Optional **staging** database (recommended, so TLS, ACL users and the cut-over can be rehearsed on a paid plan with the
same features as production): Essentials 250 MB, no replication, AWS Mumbai: **$6/month**.

Note on persistence: the rendered price table shows only "No replication", "Single-zone replication" and
"Multi-zone replication". The same official page also embeds prices for persistence variants that it does not display
(for example 250 MB single-zone replication with persistence $9). Those figures are listed in §3.2 as "embedded data,
not displayed" and must be confirmed in the console.

**Immediate next step (today's scale), for owner approval:**

1. Create one paid Essentials 250 MB subscription in AWS ap-south-1 as the `ops` database: single-zone replication,
   AOF every 1 s, eviction `noeviction`, TLS on, CIDR allow list with only the VPS egress address, RBAC users per
   service (§6), default user turned off. Cost $8/month displayed ($9 with persistence per embedded data).
2. Optionally create the $6 staging database with the same security settings.
3. Move BullMQ, locks, the OTP limiter, workflow state and pub/sub to it using the cut-over runbook
   (`REDIS_DEPLOYMENT_PLAN.md` §4), rotating credentials as part of the switch (U-02).
4. Do **not** create the `cache` database yet. Create it only when L2 caching is actually turned on (§2).

An in-place upgrade of the existing free database keeps its provider, region and endpoint (data and endpoints are
not disrupted by a plan change; region and provider are fixed at creation). Use that path only if that database is
already in the chosen Mumbai region and the credential rotation (U-02) is done as well. Otherwise create a new
subscription.

## 2. What must not be enabled until the plan is in place

| Do not enable | Until | Why |
|---|---|---|
| `REDIS_CACHE_ENABLED=true` (production L2 caching, all families) | the `cache` database exists **and** the code can send cache traffic to a separate URL (§7) | cache traffic on the free or `ops` database consumes the ops/s and network budget that queues and locks need. A `noeviction` database answers writes with errors when it fills with cache data. An evicting database can drop queue and lock keys. |
| `MENU_SNAPSHOT_REDIS=true` | same as above | the menu snapshot is the largest cache family (§4.5) |
| Redis-backed API rate limiting (R8-05 `rl:ip:*`) | `ops` database sized for it, or only on sensitive routes | adds about 1 command per API request (3,000 ops/s at 1 M users) |
| Rider presence and GEO in Redis (R10), live-order summary keys (R9) | paid `ops` and `cache` databases | about 3 commands per location ping. At 100 k users this alone is 180 ops/s (§4.4). |
| `PUSH_USE_QUEUE=1` at volume, more BullMQ queues | the `ops` database has persistence | jobs on a non-persistent database are lost on restart (U-21) |
| Starting `financial-rule-worker` | separate owner approval (unchanged) | not part of this plan |

## 3. Verified Redis Cloud facts

### 3.1 Essentials limits (current plans, "updated December 2025")

| Plan size | 30 MB (Free) | 250 MB | 1 GB | 2.5 GB | 5 GB | 12 GB |
|---|---:|---:|---:|---:|---:|---:|
| Concurrent connections per database | 30 | 256 | 1,024 | 2,500 | 5,000 | 10,000 |
| CIDR allow rules | 1 | 4 | 4–8 | 4–8 | 4–16 | 4–32 |
| Monthly total network bandwidth | 5 GB | 100 GB | 200 GB | 400 GB | 800 GB | 2,000 GB |
| Maximum throughput | 100 ops/s | 1,000 ops/s | 2,000 ops/s | 4,000 ops/s | 8,000 ops/s | 16,000 ops/s |
| Throughput cap in MB/s (ops/s ÷ 1024, per the docs) | ≈ 0.1 | ≈ 0.98 | ≈ 1.95 | ≈ 3.9 | ≈ 7.8 | ≈ 15.6 |

Conditions from the same page:

- Plan size includes replication. With replication on, the usable dataset is half the plan size (250 MB plan → 125 MB).
- The throughput figure assumes 1 KiB requests and is capped by MB/s. Cache values here average about 1.5 KB, so the
  cache database reaches its cap at about two thirds of the nominal ops/s.
- Redis notifies the customer before limiting a database that exceeds these limits.
- Essentials allows **one database per subscription** (since January 2024), so two databases means two subscriptions.
- Plan changes between Essentials sizes do not disrupt data or endpoints. Moving from no replication to single-zone
  replication (or back) is possible at any time. Multi-zone replication can only be chosen at creation.

### 3.2 Essentials prices, Mumbai (USD per month)

Source: redis.io/pricing, region table (data last updated 2026-12-21T18:00Z). "—" = no price is offered: multi-zone
replication is not offered for Essentials in either Mumbai region.

| Size | AWS ap-south-1: no replication | AWS: single-zone replication | AWS: multi-zone | GCP asia-south1: no replication | GCP: single-zone replication | GCP: multi-zone |
|---|---:|---:|---:|---:|---:|---:|
| 250 MB | $6 | $8 | — | $7 | $9 | — |
| 1 GB | $19 | $21 | — | $23 | $25 | — |
| 2.5 GB | $38 | $42 | — | $45 | $50 | — |
| 5 GB | $73 | $80 | — | $87 | $96 | — |
| 12 GB | $181 | $186 | — | $218 | $224 | — |

Persistence variants are **embedded data, not displayed**. The page's data has these fields, but the rendered table
does not show them. Their meaning is inferred from the field names. Confirm in the console.

| Size | AWS: persistence, no replication | AWS: single-zone replication + persistence | GCP: persistence, no replication | GCP: single-zone replication + persistence |
|---|---:|---:|---:|---:|
| 250 MB | $7 | $9 | $8 | $10 |
| 1 GB | $21 | $23 | $25 | $28 |
| 2.5 GB | $42 | $46 | $50 | $55 |
| 5 GB | $80 | $88 | $96 | $106 |
| 12 GB | $199 | $204 | $240 | $246 |

Headline prices on the same page: Free $0 (30 MB). Essentials "From $0.007/hour, Total $5/month" (the cheapest
region, US East). Pro "From $0.014/hour", "Minimum $200/month", "First $200 free". Essentials and Free: "Data transfer:
Included in price, limited". Pro: "Usage based".

**Not verified:** Pro prices for Mumbai (the calculator computes them in the browser and the page holds no price
data). Pro data-transfer rates. Whether Pro multi-AZ is offered in ap-south-1: multi-AZ needs a region with at least
3 zones, so confirm in the console.

Essentials with Redis Flex (RAM + SSD) is also sold in AWS Mumbai (1 GB from $6). It is not suitable here: 1 GB Flex
allows only 200 ops/s and 50 GB of network per month, and this workload is limited by ops/s and network, not by
dataset size.

### 3.3 Features by plan (official docs)

| Feature | Paid Essentials | Pro |
|---|---|---|
| Replication / auto-failover | none, single-zone, or multi-zone (multi-zone only where offered and only at creation) | single- or multi-AZ, chosen at subscription creation |
| Persistence | AOF every 1 s, snapshots 1/6/12 h | adds AOF every write |
| Backups | daily and instant | configurable |
| TLS | available, **off by default** | available |
| Mutual TLS (client certificates) | optional (the docs give no plan restriction) | optional |
| CIDR allow list | 4–32 rules by size | up to 32 rules |
| RBAC (database users and roles) | yes | yes |
| Turn off default user | yes (Security → Default user) | yes |
| Eviction policies | all 8 Redis policies. The **default is `volatile-lru`**, so `noeviction` and `allkeys-lru` must be set explicitly. | same |
| Databases per subscription | 1 | many |
| Connections | 256–10,000 | no fixed database-level limit |
| Private connectivity (VPC peering, PrivateLink) | no | yes |
| Mumbai availability | AWS ap-south-1 and GCP asia-south1. Hyderabad (ap-south-2) and Delhi (asia-south2) are Pro only. | AWS ap-south-1, ap-south-2; GCP asia-south1, asia-south2 |

The free plan is not a production candidate and is left out of this table (30 MB, 100 ops/s, no replication, no
persistence, no backups).

RBAC is configured in the console. `ACL SETUSER` and `ACL DELUSER` are not supported in Redis Cloud. `MULTI`, `EXEC`
and `DISCARD` are always permitted.

BullMQ's own production guide states that `maxmemory-policy` must be `noeviction` ("the only setting that guarantees
the correct behavior of the queues") and recommends AOF persistence. Each BullMQ Worker opens its own duplicate
connection for blocking commands.

## 4. Workload model

### 4.1 Assumptions

Inputs marked "§n" are reused from `REDIS_CAPACITY_PLAN.md`. The others are new assumptions and should be replaced by
measurements (`redis_commands_total`, `redis_cache_requests_total`, the console's ops/s and network graphs).

| Assumption | Value | Source |
|---|---|---|
| Daily active / registered | 10 % | §2 |
| Peak concurrent sessions / daily active | 10 % | §2 |
| API requests per active session | 0.3 /s | §2 |
| Orders per daily active user per day; peak active orders | 0.25; 10 % of daily orders | §2 |
| Riders online at peak; location ping interval | 1.2 × peak active orders; 5 s | §2 |
| Share of daily orders in the busiest hour | 15 % | new |
| 24 h average traffic / peak (user-driven traffic) | 35 % | new |
| Cacheable share of API requests; cache keys per cacheable request | 60 %; 2 | new |
| L1 (in-process) hit rate; L2 (Redis) hit rate | 50 % (§2, conservative); 90 % (new) | §2 / new |
| Redis commands per L1 miss | 1 GET + 0.1 SET (write-behind on L2 miss) = 1.1 | code (`packages/redis/src/cache.ts`) |
| Publishes per rider location ping | 1 to `rider:{id}` + 0.83 to `order:{id}` (riders on an order / riders online) | code (`rider-location-ping.service.ts`) |
| Publishes per order lifecycle | 16 (≈ 8 status events × 2 channels) | new |
| BullMQ jobs per order; commands per job lifecycle | 10 (push sends, ETA); 10 (add, move to active, lock, finish, events) | new. Whether a Lua script counts as one operation in Redis Cloud's ops metric is not verified. |
| OTP requests per daily active user per day; commands each | 2 %; 1 Lua call per send and 1 per verify | new; the limiter is one `EVALSHA` (`ratelimit.ts`) |
| Background load (tick leases, BullMQ idle polling, stall checks, repeatable reconcile) | 45 ops/s peak (43 measured), +5 ops/s per extra backend instance; 8 ops/s average (measured) | §1, §1a |
| Backend instances | 1 / 2 / 3 / 8 | new |
| Bytes per operation (request + reply) | cache 1.5 KB (§4); publish 0.8 KB (in + one ws-gateway copy); BullMQ 0.3 KB; background 0.25 KB (measured: ≈ 4.8 GB/month at ≈ 8 ops/s); presence 0.2 KB; poll 0.3 KB | §4 / measured / new |

### 4.2 Derived workload

| Registered | Daily active | Peak sessions | Peak API req/s | Orders/day | Peak active orders | Riders online | Location pings/s |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1,000 | 100 | 10 | 3 | 25 | 3 | 3–4 | 0.6–1 |
| 10,000 | 1,000 | 100 | 30 | 250 | 25 | 30 | 6 |
| 100,000 | 10,000 | 1,000 | 300 | 2,500 | 250 | 300 | 60 |
| 1,000,000 | 100,000 | 10,000 | 3,000 | 25,000 | 2,500 | 3,000 | 600 |

(Same as `REDIS_CAPACITY_PLAN.md` §3, which rounds the 1,000 tier up.)

### 4.3 Redis commands per request or event

| Request / event | Key families | L2 off (today's default) | L2 on |
|---|---|---|---|
| Home, discovery, store lists | `config:*`, `geo:layout:*`, `stores:cand:*`, `store:{id}:avail` | 0 | 1.1 per key on an L1 miss |
| Menu open | `menu:snap:*`, `commission:store:*`, offers | 0 | 1.1 per key on an L1 miss |
| Cart, bill, checkout | `pricing:ruleset:*`, commission (money paths re-check the Postgres version) | 0 | 1.1 per key on an L1 miss |
| Average over all API requests | — | **0** | **0.66** (0.6 × 2 × 0.5 × 1.1) |
| Order status change | `PUBLISH order:{id}` (+ rider or store channel); push jobs if queued | ≈ 2 + jobs | same |
| Rider location ping | `PUBLISH rider:{id}` + `order:{id}`; R10 presence `GEOADD`/`HSET`/`EXPIRE` (not built) | ≈ 1.8 | ≈ 1.8 + 3 with R10 |
| OTP send / verify | `rl:otp:*` (one Lua call) | 1 | 1 |
| Live-order poll every 4 s (R9-01, not built) | `cust:{id}:active-orders` | 0 | 1 |
| Realtime socket connect | ws ticket burn (`SET NX`) | 1 | 1 |
| Tick leases, reconcile schedule | `lease:tick:*`, `lock:*`, BullMQ repeatable | in the background figure | same |

### 4.4 Peak ops/s

| Registered | Today's code, one database, L2 off | `ops` database (+ R10 presence) | `cache` database (L2 on + R9 polls) | Both, if kept in one database |
|---:|---:|---:|---:|---:|
| 1,000 | 46 | 48 | 3 | 51 |
| 10,000 | 57 | 75 | 26 | 101 |
| 100,000 | 177 | 357 | 260 | 618 |
| 1,000,000 | 1,296 | 3,096 | 2,605 | 5,701 |

Breakdown at 100 k: background 55, pub/sub 112, BullMQ 10, OTP < 1, presence 180 (`ops`); cache 198, live-order
polls 63 (`cache`). With L2 off, today's code stays under the free plan's 100 ops/s up to about 10 k users
(57 ops/s), but it passes the 70 % alert line soon after, and R10 presence alone takes it to 75 ops/s at 10 k. Today's
43 ops/s snapshot already uses 43 % of the cap.

### 4.5 Memory

Dataset sizes are from `REDIS_CAPACITY_PLAN.md` §4 (key count × value size × 1.3 overhead, stale menu versions × 1.5),
split by database:

| Registered | `ops` (BullMQ, counters, presence) | `cache` (menus, item config, store data, candidates, config, offers, search, routes, tracking) | Main key counts (cache) |
|---:|---:|---:|---|
| 1,000 | ≈ 12 MB (measured, almost all BullMQ: failed jobs are kept forever until R12-02 ships) | ≈ 2 MB | ≈ 20 menu snapshots, ≈ 60 item configs |
| 10,000 | ≈ 6 MB (12 MB before R12-02) | ≈ 4 MB | ≈ 40 menu snapshots, ≈ 100 item configs, ≈ 100 candidate lists |
| 100,000 | ≈ 7 MB | ≈ 19 MB | ≈ 375 menu snapshots, ≈ 1,100 item configs, ≈ 1,000 candidate lists, ≤ 5,000 search keys |
| 1,000,000 | ≈ 25 MB | ≈ 123 MB | ≈ 3,750 menu snapshots (6 KB assumed; 2.6 KB measured for the largest current menu), ≈ 10,750 item configs, ≈ 10,000 candidate lists, ≤ 5,000 search keys |

BullMQ's upper bound is about 14 MB per busy queue (10,000 completed jobs kept 24 h and 1,000 failed jobs kept 7 days,
about 1.3 KB each; `packages/queue/src/producer.ts`). Memory is never the deciding limit below 1 M users. A 250 MB plan
with replication (125 MB usable) covers the `ops` role at every tier.

### 4.6 Connections

| Registered | `ops` steady / during a rolling deploy | `cache` steady / deploy |
|---:|---:|---:|
| 1,000 | 14 / 17 (`REDIS_CAPACITY_PLAN.md` §7) | 0 (L2 off) |
| 10,000 | 17 / 20 | 2 / 3 |
| 100,000 | 20 / 23 | 3 / 4 |
| 1,000,000 | ≈ 49 / 52 (8 backend × 3; workers scaled: notification ×4, ws-gateway ×4, eta ×2) | 8 / 9 |

Add 1–2 per web app if the dashboard, partner site or customer site gets Redis (`gm-dashboard`, `gm-web-otp`). Add 2
for financial-rule-worker if it is approved. Every tier is far below the 256 connections of a 250 MB plan. The
free plan's 30 is nearly reached at about 100 k users (23 during a deploy, more with web apps) and exceeded at 1 M.

### 4.7 Network (monthly total) and peak MB/s

| Registered | `ops` | `cache` (L1 hit 50 %) | `cache` if L1 hit is 90 % |
|---:|---:|---:|---:|
| 1,000 | ≈ 7 GB | ≈ 3 GB | < 1 GB |
| 10,000 | ≈ 18 GB | ≈ 30 GB | ≈ 7 GB |
| 100,000 | ≈ 126 GB (≈ 55 GB with throttled location fan-out) | ≈ 297 GB, 0.31 MB/s peak | ≈ 74 GB |
| 1,000,000 | ≈ 1,215 GB (≈ 500 GB throttled), 1.27 MB/s peak | ≈ 2,970 GB, 3.1 MB/s peak | ≈ 736 GB |

"Throttled" means about 0.25 publishes per location ping, which gives the 150 messages/s at 1 M that
`REDIS_CAPACITY_PLAN.md` §4 assumes. Each additional ws-gateway instance receives one more copy of every message,
because each instance pattern-subscribes to every channel. At 1 M users with 4 gateways, `ops` traffic is ≈ 690 GB/month
even with throttling.

**Network, not memory, is the Essentials limit that binds first.** It is the reason for the 1 GB plans at 100 k and
for Pro at 1 M. Two measurements decide the cache size at 100 k: the real L1 hit rate (likely well above 50 %, because
hot keys are few and L1 TTLs are 30–60 s) and the real bytes per command. Measure both before buying anything above
250 MB.

## 5. One database or two

| | One database | Two databases: `ops` + `cache` (**recommended once L2 is on**) |
|---|---|---|
| Eviction | one policy for two workloads. `noeviction`: a full database rejects writes, so BullMQ and the OTP limiter fail too. `allkeys-lru`: queue and lock keys can be dropped. `volatile-lru` (the Redis Cloud default) can evict locks and limiter counters, which have TTLs. | `ops` uses `noeviction` (BullMQ requires it); `cache` uses `allkeys-lru`. Eviction can never touch jobs, locks or limits. |
| Persistence and HA | paid for cache data that does not need it | only `ops` pays for replication and AOF. `cache` has none: a cache loss means a cold start, and Postgres is protected by the breaker and the query gate. |
| Limits | cache bursts share the ops/s, MB/s and monthly network of queues and locks | separate budgets (Essentials limits are per subscription) |
| Cost | lowest | +$6/month at 10 k, +$19 at 100 k (AWS Mumbai) |
| Code | works today (one `REDIS_URL`) | needs a separate cache connection (§7) |

At today's scale there is no cache traffic, so one paid `ops` database is enough. Create the second database when L2
is turned on.

## 6. Target configuration

| Setting | `ops` | `cache` | staging |
|---|---|---|---|
| Plan | Essentials 250 MB → 1 GB at ~100 k | Essentials 250 MB → 1 GB at ~100 k | Essentials 250 MB |
| Region | AWS ap-south-1 (or GCP asia-south1, §1) | same as `ops` | same |
| Replication | single-zone (multi-zone is not offered for Essentials in Mumbai; Pro at 1 M) | none | none |
| Persistence | AOF every 1 s (up to ~1 s of writes can be lost; money paths stay idempotent in Postgres) | none | none |
| Eviction | `noeviction` (set explicitly; default is `volatile-lru`) | `allkeys-lru` | as production per role |
| TLS | on; clients use `rediss://` and verify certificates, trusting **all** certificates in the console's CA bundle (`REDIS_TLS_CA_FILE`) | on | on |
| Mutual TLS | optional; the client code has no client-certificate option yet (§7) | optional | — |
| CIDR allow list | VPS egress address only | same | staging host only |
| Default user | off, after the RBAC users work | off | off |
| RBAC users (console roles, from `REDIS_SECURITY.md` §2) | `gm-queue` (BullMQ prefix; scripts, blocking pops, `CLIENT SETNAME`, `INFO`), `gm-backend` (locks, limiter, workflow keys, publish/subscribe), `gm-ws` (channel subscribe + `ws:*` tickets), later `gm-dashboard`, `gm-web-otp` | `gm-backend` (read/write cache prefix, `inv` channel only if it moves here) | same users, separate passwords |
| Denied commands | `FLUSHALL`, `FLUSHDB`, `CONFIG`, `KEYS`, `MONITOR`, `DEBUG`, `SHUTDOWN`, `MODULE`, `ACL` | same | same |
| Alerts | memory > 60 %, ops/s > 70 %, connections > 70 %, any eviction, network > 70 % of the monthly allowance pro-rata | memory > 80 % (eviction is expected), ops/s and network > 70 % | — |

## 7. Prerequisites before the cache database is used

1. **Second connection URL.** Today every role (cmd, subscriber, queue) reads one `REDIS_URL`
   (`packages/redis/src/client.ts`). L2 `getOrLoad`, the route cache and the menu snapshot need their own URL and
   client before the split. This is not implemented.
2. **Explicit eviction policy** on both databases. The Redis Cloud default (`volatile-lru`) is wrong for both roles.
3. **ACL roles verified in staging** with a real BullMQ worker before production (`REDIS_DEPLOYMENT_PLAN.md` §4 step 4).
4. **Mutual TLS** would need client certificate and key options in `packages/redis/src/tls.ts` (it supports CA bundle,
   server name and TLS-required only).
5. **Measure first:** L1 hit rate and bytes per command after the `ops` move. Use them to size the cache database
   instead of the conservative figures in §4.

## 8. Not verified / open

- Pro prices in Mumbai, Pro data-transfer rates, Pro multi-AZ availability in ap-south-1.
- Persistence surcharges (embedded in the official page but not displayed).
- Whether Redis Cloud counts a Lua script (BullMQ, limiter, lock release) as one operation in its throughput limit.
- Round trip from the VPS to AWS ap-south-1 versus GCP asia-south1.
- How the monthly network allowance is counted (both directions are assumed here, as "total" suggests).
- All workload assumptions marked "new" in §4.1.

## 9. Sources (accessed 2026-12-22/23)

- Pricing page, plan headlines and the embedded per-region Essentials price data (data `_updatedAt` 2026-12-21):
  https://redis.io/pricing/
- Pro pricing calculator (prices computed in the browser; FAQ on region lock and data transfer):
  https://redis.io/pricing/calculator/
- Essentials plan limits (connections, bandwidth, ops/s, CIDR rules, replication included in size):
  https://redis.io/docs/latest/operate/rc/subscriptions/view-essentials-subscription/essentials-plan-details/
- Essentials upgrade rules, one database per subscription:
  https://redis.io/docs/latest/operate/rc/subscriptions/view-essentials-subscription/
- Plan comparison: https://redis.io/docs/latest/operate/rc/subscriptions/
- High availability and replication: https://redis.io/docs/latest/operate/rc/databases/configuration/high-availability/
- Data persistence: https://redis.io/docs/latest/operate/rc/databases/configuration/data-persistence/
- Eviction policies: https://redis.io/docs/latest/operate/rc/databases/configuration/data-eviction-policies/
- TLS: https://redis.io/docs/latest/operate/rc/security/database-security/tls-ssl/
- RBAC: https://redis.io/docs/latest/operate/rc/security/access-control/data-access-control/role-based-access-control/
- Default user: https://redis.io/docs/latest/operate/rc/security/access-control/data-access-control/default-user/
- CIDR allow list: https://redis.io/docs/latest/operate/rc/security/cidr-whitelist/
- Supported regions: https://redis.io/docs/latest/operate/rc/supported-regions/
- BullMQ production guide (noeviction, AOF): https://docs.bullmq.io/guide/going-to-production
- BullMQ connections (duplicate blocking connection per Worker): https://docs.bullmq.io/guide/connections
