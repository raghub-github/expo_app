# Redis — Architecture (current and proposed)

Status: **proposal, awaiting approval**. Nothing here is implemented yet. Evidence: `REDIS_EXISTING_AUDIT.md`.

## 1. Principles

1. **Postgres stays the source of truth** for orders, payments, wallet ledgers, pricing rules, settlements, payouts and
   durable events. Redis holds copies, counters, short-lived coordination state and ephemeral fan-out only.
2. **Redis must never make the platform less available than Postgres alone.** Every Redis call has a bounded timeout
   and a defined fallback (read caches → Postgres; limits → in-process limits; locks → see §9; fan-out → client polling).
3. **No app talks to Redis.** Customer, rider and merchant apps reach Redis-backed behaviour only through authenticated
   backend APIs and the ws-gateway. No Redis variable is ever `EXPO_PUBLIC_*` or `NEXT_PUBLIC_*`.
4. **Measure before caching.** At today's scale the API spends ≤ 112 ms (p50) per public read; most user-visible time is
   network. New caches are added when measurements show database time worth removing, or when a second backend
   instance makes in-process caches inconsistent.
5. **Reuse what exists.** One client library (ioredis, already used by 9 packages and required by BullMQ), one shared
   package (`packages/redis`), existing in-process caches stay as L1.

## 2. Responsibility matrix (brief §9)

| Concern | Frontend (apps) | Backend (Fastify) | Redis | Postgres |
|---|---|---|---|---|
| Rendering, navigation, animation, forms, cart interactions | ✔ | | | |
| Server-state cache (TanStack Query), client state (Zustand), persistence (MMKV), images (expo-image) | ✔ | | | |
| Authentication, authorisation, sessions | token storage (SecureStore) | ✔ verify + authorise | revocation *signals* only (multi-instance) | ✔ sessions, devices |
| Pricing, billing, offers eligibility, final payable | display only | ✔ authoritative | ruleset/config **copies** by version | ✔ rules, redemptions, orders |
| Serviceability, routing, distance | display/estimate only | ✔ authoritative | route/geo **cache** | ✔ pincode/geo data, route cache table |
| Orders, payments, refunds, wallet | display | ✔ | — (fan-out of status changes only) | ✔ |
| OTP send limits, API rate limits | | ✔ | ✔ counters (atomic) | |
| Background tick exclusivity | | ✔ | ✔ leases (with outage policy) | fallback lease (multi-instance) |
| Realtime fan-out | WS client + polling fallback | publish after commit | ✔ Pub/Sub | ✔ durable record |
| Job queues | | producers | ✔ BullMQ (non-evicting, persistent DB) | ✔ durable record of business effect |

## 3. Current architecture

```mermaid
flowchart LR
  subgraph Apps
    C[Customer app]
    R[Rider app]
    M[Merchant app]
  end
  subgraph VPS["Hostinger VPS (single host)"]
    N[nginx]
    B[backend Fastify]
    WS[ws-gateway]
    PW[payment-worker]
    NW[notification-worker idle]
    EW[eta-worker idle]
    OR[outbox-relay idle]
    D[dashboard / partnersite / cxsite]
  end
  RC[("Redis Cloud free tier<br/>ap-south-1")]
  PG[("Supabase Postgres<br/>ap-south-1 pooler")]
  SR[Supabase Realtime]
  C & R & M --> N --> B
  C & R & M -. ws .-> N -.-> WS
  C & M -. store/menu/offers changes .-> SR
  B --> PG
  B -- "locks, OTP limits, caches, publish" --> RC
  WS -- psubscribe --> RC
  PW -- BullMQ reconcile every 60 s --> RC
  PW -- HTTP --> B
  NW & EW & OR --> RC
  OR --> PG
  D --> PG
  D -. optional .-> RC
```

## 4. Proposed architecture

```mermaid
flowchart LR
  subgraph Apps
    C[Customer]
    R[Rider]
    M[Merchant]
  end
  subgraph VPS
    N[nginx]
    B["backend<br/>L1 in-process caches"]
    WS[ws-gateway]
    PW[payment-worker]
    D[dashboard / partnersite / cxsite]
  end
  subgraph RedisProd["Redis — production (TLS, ACL users)"]
    OPS[("ops: noeviction + AOF + replica<br/>locks, limits, queues, pub/sub, workflow state")]
    CA[("cache (split later): LRU, no persistence<br/>menus, geo, routes, config")]
  end
  RD[("Redis — development (separate)")]
  PG[(Postgres — source of truth)]
  C & R & M --> N --> B
  C & R & M -. ws .-> WS
  B -- "timeout ≤ 250 ms + circuit breaker" --> OPS
  B -. "cache reads/writes" .-> CA
  WS --> OPS
  PW --> OPS
  D -- "own ACL user" --> OPS
  B --> PG
  Dev[local development] --> RD
```

Until cache traffic justifies a split (`REDIS_CAPACITY_PLAN.md` §4), `ops` and `cache` are **one** database with
`noeviction`; every cache key has a TTL and bounded cardinality, and memory alarms fire at 60 % / 80 %.

## 5. Client and connections (brief §27–28)

**Client: ioredis 5.11.1 (keep).** It is already used by 9 packages, BullMQ requires it, it supports TLS, ACL users,
`commandTimeout`, pipelines, Pub/Sub, Streams and Cluster. Adding the official `redis` client would duplicate it with no
gain. `@fastify/redis` is not needed (the shared package already owns lifecycle).

**Module: extend `packages/redis`** (shared by backend and workers — the repo convention) rather than a new
`backend/src/infrastructure/redis`. Planned files:

| File | Responsibility |
|---|---|
| `config.ts` | parse/validate env (§6), environment prefix, TLS required in production |
| `connections.ts` | three connection roles (below), lifecycle, graceful shutdown, health |
| `breaker.ts` | circuit breaker: open after N timeouts/errors in a window, half-open probe, metrics |
| `keys.ts` | key builder `gatimitra:{env}:v1:{domain}:…`, HMAC for personal identifiers, length/charset checks |
| `codec.ts` | JSON + optional brotli for values > 2 KB, schema version tag |
| `cache.ts` | cache-aside `getOrLoad` with in-process single-flight, TTL jitter, negative caching, optional stale-while-revalidate |
| `invalidate.ts` | targeted delete-after-commit + Pub/Sub broadcast so every instance drops its L1 copy |
| `ratelimit.ts` | atomic fixed-window/sliding-window counters in one round trip (Lua or `MULTI` with `EXPIRE … NX`) |
| `lock.ts` | leases with owner token, bounded acquire time, outage policy (§9) |
| `metrics.ts` | observer hook → backend Prometheus counters (hits, misses, latency, errors, timeouts, breaker state) |

| Role | Used by | Options |
|---|---|---|
| `cmd` | cache, limits, locks, publish | **as built:** cache calls 250 ms deadline (`REDIS_CACHE_TIMEOUT_MS`), every other command 500 ms (`REDIS_COMMAND_TIMEOUT_MS`, the connection's `commandTimeout`) — measured round trip p95 3.33 ms; `connectTimeout` 2 s, `keepAlive`, `enableOfflineQueue:false`, `maxRetriesPerRequest:0`, no re-send of in-flight commands, breaker |
| `sub` | Pub/Sub subscribers (backend config bus, ws-gateway) | separate connection (a subscribed connection cannot run commands); auto-resubscribe |
| `queue` | BullMQ producers/workers | **no** `commandTimeout` (blocking `BZPOPMIN`), `maxRetriesPerRequest:null` for workers; today BullMQ shares the `cmd` client — it must get its own before timeouts are added |

Health: `/v1/health` keeps reporting the API as healthy when Redis is down (Redis is degraded, not fatal); a separate
`/v1/internal/redis-health` reports breaker state and last round-trip time. **As built:** workers write a heartbeat
file every 30 s; their Docker HEALTHCHECK reads its age and opens no connection. The heartbeat stops when a worker's
own queue connection is terminally closed, so only a frozen process or a dead connection turns the container unhealthy.

Development isolation (as built): outside `NODE_ENV=production` the Redis client refuses a non-local `REDIS_URL`
(opt in: `REDIS_ALLOW_REMOTE_IN_DEV=true`) and the backend refuses a non-local `DATABASE_URL`
(`ALLOW_REMOTE_DB_IN_DEV=true`). Production images set `NODE_ENV=production`.

## 6. Environment configuration (brief §29, reconciled with existing names)

| Variable | Status | Meaning |
|---|---|---|
| `REDIS_URL` | existing | `rediss://` (TLS) required when `NODE_ENV=production` |
| `REDIS_OPTIONAL` | existing | keep; production default stays "required" for limits/locks semantics |
| `REDIS_QUEUE_URL` | new, optional | separate queue database later; defaults to `REDIS_URL` |
| `REDIS_KEY_PREFIX` | new | default `gatimitra:{prod,stg,dev}:v1` |
| `REDIS_CONNECT_TIMEOUT_MS` / `REDIS_COMMAND_TIMEOUT_MS` | new | 2,000 / 250 defaults (validated ranges) |
| `REDIS_CACHE_ENABLED` | new | kill switch for all new caches (reads go straight to Postgres) |
| `REDIS_REALTIME_ENABLED` | new | kill switch for publish (clients keep polling) |
| `REDIS_LOCK_FALLBACK` | new | `local` (single backend instance) or `none`; see §9 |
| `PUSH_USE_QUEUE`, `RECONCILER_LEGACY_TICK_ENABLED` | existing | unchanged |

Separate credentials per environment and per service (ACL users); namespaces are not a security boundary.

## 7. Data structures (brief §31)

| Structure | Use in GatiMitra | Complexity | Cardinality (1 M registered) | Expiry | Notes |
|---|---|---|---|---|---|
| String (JSON/brotli) | menu snapshots, config, geo layouts, route results | GET/SET O(1) | ~10⁴–10⁵ | TTL + version | values ≤ 64 KB; compress > 2 KB |
| Hash | store availability (`open`, `busy`, `until`), tracking snapshot fields | HGET/HSET O(1) | stores ~2.5 k; active orders ~2.5 k | TTL | partial updates without rewriting JSON |
| Counter (String INCR) | OTP limits, API rate limits | O(1) | phones/IPs active in window | EXPIRE in same round trip | atomic script |
| Set | invalidation index only where a version key cannot be used | O(1) add | small | TTL | avoid unbounded sets |
| Sorted set | trending searches (if justified), BullMQ internals | O(log n) | ≤ 1 k members per zone | periodic trim | only with evidence |
| GEO | nearby **rider** candidates (later, R10) | GEOSEARCH O(N+log M) | riders online ~3 k | presence TTL | candidates only; exact checks in Postgres/engine |
| Pub/Sub | ws fan-out, L1 invalidation bus | O(subscribers) | channels per active order | — | ephemeral; clients poll as backup |
| Streams | **not now** — Postgres outbox is the durable log | O(1) XADD | — | MAXLEN | revisit for replayable fan-out at multi-instance scale |
| List | none (BullMQ manages its own) | — | — | — | no custom queues |

## 8. Multi-layer caching (brief §32)

```mermaid
flowchart TB
  L1A["L1 TanStack Query (memory)"] --> L2A["L2 MMKV (disk, safe data only)"]
  L2A --> API["Backend API"]
  API --> L3["L3 in-process cache (hot, safe config, ≤ 60 s or version-keyed)"]
  L3 --> L4["L4 Redis (shared across instances)"]
  L4 --> L5[("L5 Postgres (authoritative)")]
  IMG["expo-image + HTTP/CDN"] -. images bypass Redis .- API
```

| Dataset | L1/L2 app | L3 in-process | L4 Redis | Postgres |
|---|---|---|---|---|
| Public config, categories, plans | ✔ | ✔ | when >1 instance | ✔ |
| Banners/ads by zone | ✔ | ✔ 60 s | ✔ | ✔ |
| Store candidates by geo bucket | ✔ | ✔ 60 s (exists) | ✔ | ✔ exact checks |
| Menu snapshot | ✔ (ETag/304 exists) | ✔ version-keyed | ✔ version-keyed | ✔ |
| Store availability | — | ✔ ≤ 5 s | ✔ hash, 15 s TTL, deleted on change | ✔ |
| Pricing rulesets/commission | — | ✔ (exists) | ✔ version-keyed | ✔ |
| Final bill | — | ✔ 20 s per full input (exists) | ✘ | ✔ on order |
| Wallet balance, payments | — | ✘ | ✘ | ✔ |
| Route distance | — | ✔ (exists) | ✔ (exists) | ✔ (exists) |

## 9. Locks, atomicity and the outage policy (brief §37)

Current: `withLock` = `SET lock:{name} token NX PX ttl` + Lua compare-and-delete. Correct for a single Redis, but
(F-03/F-04) a stall hangs it and an error skips the tick.

Proposed:
1. Bounded acquire (`cmd` timeout 1 s). Outcome is one of `acquired`, `held-elsewhere`, `redis-unavailable`.
2. On `redis-unavailable`: a call that passes `{ fallback: "local" }` runs under an in-process mutex (same TTL as the
   Redis lock) while `REDIS_LOCK_FALLBACK=local` (default); every other call skips, as before. Only idempotent ticks
   opt in, because a rolling deploy runs two backend containers for about a minute (store schedule, ranking metrics,
   prevent-services expiry, rider location housekeeping). Money and dispatch ticks keep skipping (see F-21).
   `REDIS_LOCK_FALLBACK=none` turns every opt-in off. Counter: `redis_lock_acquire_total{outcome="acquired_local"}`.
   When a second instance is added, add a Postgres lease row
   (`UPDATE job_leases SET owner=$1, expires_at=now()+ttl WHERE name=$2 AND expires_at < now()`) as fallback.
3. Lease renewal for ticks that can outlive their TTL; release only by owner token.
4. Money paths never rely on the lock for correctness: reconcilers, finalisation and settlement already use Postgres
   compare-and-set/idempotency; the lock only avoids duplicate work. F-12 (two reconcile schedulers) is verified before
   any change.
5. Rate-limit and OTP counters: one round trip, atomic (`SET NX EX` + `INCR` + `EXPIRE … NX` in a Lua script);
   phone numbers hashed with a server-side key.

## 10. Hosting decision D-1 (needs owner choice after R0 measurement)

| | A. Redis on the VPS (Docker, private network) | B. Paid Redis Cloud, ap-south-1 (TLS, replica, AOF) | C. Keep current free database |
|---|---|---|---|
| Latency from backend | ~0.1 ms | depends on VPS location (R0) | same as B |
| Encryption | not needed on the private Docker network | TLS | not adequate (S-01) |
| Availability | tied to the VPS (already the single point of failure) | managed replica + failover | none |
| Connections / memory | VPS RAM (unknown headroom) | plan-based (≥ 256 connections on paid tiers) | 30 / ~30 MB |
| Multi-host future | must move later | ready | no |
| Ops burden | backups, upgrades, monitoring on us | low | low |
| Cost | none extra | paid plan (quote from console) | free |

Recommendation: **B** if the VPS is in or near Mumbai (R0 p50 ≤ 5 ms); **A** if it is not, until the backend moves
near Mumbai. **C is rejected** (S-01, F-05, F-06). Development/staging use separate free databases in either case.

## 11. Cache-aside, hit and miss (brief §33)

```mermaid
sequenceDiagram
  participant A as App
  participant B as Backend
  participant L as L1 in-process
  participant R as Redis
  participant P as Postgres
  A->>B: GET (authenticated if needed)
  B->>B: authorise, build canonical key (scope included)
  B->>L: get(key)
  alt L1 hit
    L-->>B: value
  else L1 miss
    B->>R: GET key (timeout 250 ms)
    alt Redis hit
      R-->>B: value
      B->>L: set (short TTL)
    else miss / timeout / breaker open
      B->>B: single-flight: one loader per key per instance
      B->>P: authoritative query
      P-->>B: rows
      B->>R: SET key value EX ttl±jitter (fire-and-forget)
      B->>L: set
    end
  end
  B-->>A: response (ETag where versioned)
```

Rules: never cache an unauthorised or error response; personal data only under keys that contain the owner's id and
are read only after authorising that owner; responses that mix public and personal data are split, the public part is
cached and the personal overlay is computed per request (menu flash-sale overlay, personalised rating).

## 12. Consistency and invalidation (brief §34)

* **Version-keyed** (preferred): menus (`menuVersion`), pricing rulesets, offers, commission. A new version writes a
  new key; old keys age out. No delete race: a slow reader can only re-populate the *old* key nobody asks for.
* **Delete after commit** for entity snapshots (store availability, store metadata): the write path deletes/overwrites
  after the Postgres transaction commits, then broadcasts `inv:{domain}:{id}` so each instance drops its L1 copy.
* **Race guard:** a loader reads the version *before* loading and writes under that version's key, so a slow loader
  can only fill an old key. Where the version lives in Postgres (menu fingerprint, `offer_pricing_cache_version`,
  ruleset version), no Redis marker is kept: writers that bypass the backend (partnersite) still move the version.
* **TTL is a safety net, not the mechanism**, for correctness-sensitive data; no pattern deletes (`SCAN … DEL`) in
  request paths.
* **`getOrLoad` guarantees (as built):** single-flight per process (N instances → at most N loads per miss); an
  invalidation marks in-flight loads stale (they answer their own waiters, are not cached, later callers reload);
  `invalidateCached` waits for this instance's pending L2 write of the key before its `DEL`; instances that wrote the
  key in the last 10 s re-delete it when the broadcast arrives; `maxAgeMs` caps an entry at the validity of the data
  it holds (commission rule `effective_to`, subscription expiry). Redis L2 is opt-in (`REDIS_CACHE_ENABLED=true`).
* Sources of invalidation: merchant app + partnersite (menu, prices, availability, store open/close, offers),
  dashboard (pricing, commission, offers, zones), backend ticks (store schedule), rider events (tracking).

```mermaid
sequenceDiagram
  participant M as Merchant/Admin
  participant B as Backend
  participant P as Postgres
  participant R as Redis
  participant I as Other backend instances
  M->>P: update menu item price (backend or partnersite)
  P-->>P: updated_at trigger moves the menu fingerprint
  B->>R: PUBLISH inv:menu:{store} (backend writers only, optional)
  R-->>I: inv:menu:{store}
  I->>I: drop L1 menu version
  Note over B,R: next read gets fingerprint n+1 from Postgres and builds menu:{store}:v{n+1}, v{n} expires by TTL
```

## 13. Stampede, penetration and cardinality (brief §36)

| Risk | Protection |
|---|---|
| Many misses for one key | in-process single-flight per key; distributed `SET NX` loader lease only for proven hot keys (menus at scale) |
| Simultaneous expiry | TTL jitter ±10–20 %; version keys don't expire together |
| Non-existent entities | negative cache 30–60 s (`∅` marker) for store/menu ids |
| Unbounded search keys | normalise (lower-case, trim, collapse spaces), cache only queries with ≥ 2 requests/min, cap 2,000 keys per zone, TTL ≤ 120 s |
| High-cardinality locations | geo buckets (H3 res 7 or 0.01° grid ≈ 1.1 km) for discovery only; exact distance per request |
| Cache poisoning | only server-built values are cached; keys never include raw client strings without validation |
| Hot keys | L1 absorbs repeats; menu snapshots compressed |
| Stale financial data | never serve stale payment, wallet or eligibility data as authoritative |

## 14. Domain designs

### 14.1 Home and discovery (report §23)

```mermaid
sequenceDiagram
  participant A as App
  participant B as Backend
  participant R as Redis
  participant P as Postgres
  A->>A: render MMKV/TanStack cached home immediately
  par independent requests
    A->>B: /v1/app-assets/customer
    B->>R: config:app-assets:customer (5–30 min)
  and
    A->>B: /v1/geo/food-home-layout?lat,lng
    B->>R: geo:layout:food:{bucket}:v{zoneVer} (1–10 min)
  and
    A->>B: /v1/stores/nearby?lat,lng
    B->>R: stores:cand:{bucket}:{type} (30–120 s)
    B->>P: exact distance/radius + live status filter
  end
  B-->>A: separate responses, each with its own freshness
```

No single "home" key; each dataset has its own key, TTL and invalidation. Store candidates are a superset by bucket;
the approved air-distance rule (`min(MAX_RADIUS_KM, delivery_radius_km)`) is applied per request on exact coordinates.

### 14.2 Menu and merchant (report §24)

```mermaid
flowchart TD
  Q["GET /v1/merchants/:id/menu"] --> V["menu version: Postgres fingerprint getMenuVersion (L1 ≤ 5 s)"]
  V -->|If-None-Match matches| N304[304 Not Modified]
  V --> S{"snapshot menu:{store}:v{n}:c{commission}:o{offers}"}
  S -->|hit| O
  S -->|miss| DB["Postgres: categories + items + commission + store offers"] --> W[write snapshot, brotli] --> O
  O["per request: effective stock from raw fields, flash-sale overlay (customer), live status hash"] --> RESP[response]
```

Availability changes (`store:{id}:avail` hash) never invalidate the menu snapshot. Checkout re-prices on the server.
The snapshot stores raw stock fields (`in_stock`, `out_of_stock_manual`, `out_of_stock_until`, category stock fields)
and the effective stock is computed per request, because a timed "out of stock until" ends without any row update.
Item configuration (variants, add-ons, modifiers) is keyed by its own fingerprint: `getMenuVersion` does not cover
those tables.

### 14.3 Geo and Mapbox routing (report §25)

```mermaid
flowchart LR
  REQ[route request] --> K["key: provider · profile · origin≈ · dest≈ · vehicle · cfgVer · time bucket"]
  K --> L1{L1} -->|miss| R{Redis} -->|miss| DBC{route_distance_cache} -->|miss| MB[Mapbox → OSRM → haversine]
  MB --> STORE[store compact result: meters, seconds, source — geometry only when the caller needs it]
```

Discovery uses rounded coordinates; fares use the backend's own shortest route (existing rule) and never a client
distance. Mapbox **temporary geocoding results are not stored** (provider terms); routing response storage terms must
be confirmed with Mapbox before extending retention beyond today's 10–30 min (open question Q-6).

### 14.4 Billing and quotes (report §26)

```mermaid
sequenceDiagram
  participant B as Backend bill engine
  participant L as L1
  participant R as Redis
  participant P as Postgres
  B->>L: ruleset version (≤ 5 s)
  alt version unknown
    B->>P: SELECT version FROM billing_ruleset_version
    P-->>B: n
  end
  B->>R: pricing:ruleset:v{n} (immutable)
  R-->>B: rules (or miss → Postgres, then store)
  B->>B: compute bill from server-side cart, address, route, rules
  Note over B: final payable not shared, quote binding = customer + cart hash + address + ruleset version + expiry
```

### 14.5 Payment safety (report §27)

Redis plays **no** authoritative part: Razorpay order ids, payment verification, webhooks, refunds and finalisation stay
on Postgres unique constraints, idempotency keys and compare-and-set (as today). Redis may add a short request
de-duplication marker (fail-open), never the only guard. A Redis failure therefore cannot create a duplicate order or
payment. Payment reconciliation (BullMQ every 60 s today) must keep working in an outage — covered by the lock outage
policy and by the legacy tick option.

### 14.6 Orders and tracking (report §28)

```mermaid
sequenceDiagram
  participant RA as Rider app
  participant B as Backend
  participant P as Postgres
  participant R as Redis Pub/Sub
  participant W as ws-gateway
  participant C as Customer app
  RA->>B: status = PICKED_UP
  B->>P: transaction (status, seq = seq+1)
  P-->>B: commit
  B->>R: HSET order:{id}:track status seq eta (TTL 15 min)
  B->>R: PUBLISH order:{id} {status, seq}
  R-->>W: message
  W-->>C: push if C subscribed with a valid ticket for order:{id}
  C->>C: apply only if seq > last seq
  loop backup
    C->>B: poll /v1/orders/:id/tracking (slowed while WS healthy)
  end
```

Channels are per order/rider/store/zone and authorised by the backend-minted single-use ticket; no broadcast of every
event to every client. Rider location fan-out is throttled (≤ 1 per 3–5 s per order).

## 15. Pub/Sub, Streams, queues (brief §38–39)

| Workload | Today | Recommendation |
|---|---|---|
| Order/rider/store realtime | Pub/Sub + app polling | keep; add `seq` versions and payload schema version |
| L1 cache invalidation | referral config only | generalise `inv:*` bus |
| Durable domain events | Postgres `event_outbox` (only financial-rule events) | keep Postgres outbox; Streams not justified |
| Payment reconciliation | BullMQ repeatable (60 s) | keep on the non-evicting `ops` DB; `removeOnFail {age: 7 d, count: 1000}`; verify F-12 |
| Push sending | inline (`PUSH_USE_QUEUE=0`) | keep inline until volume needs a queue |
| ETA recalc, webhook retry, referral, financial-rule notify | unused / not deployed | decide per worker: remove from deploy or wire up (R12); free their connections |

## 16. Failure handling (brief §41)

```mermaid
flowchart TD
  CALL[Redis call] --> BR{breaker open?}
  BR -->|yes| FB
  BR -->|no| T{reply within timeout?}
  T -->|yes| OK[use result]
  T -->|no / error| CNT[count failure, maybe open breaker] --> FB
  FB{call type}
  FB -->|read cache| PGR[Postgres + DB load protection]
  FB -->|OTP / rate limit| MEM[in-process limits — never unlimited SMS]
  FB -->|tick lock| POL[lock outage policy §9]
  FB -->|publish| POLL[skip, clients poll]
  FB -->|queue enqueue| INL[inline fallback or retry from Postgres record]
```

| Failure | Read caches | Limits | Locks | Realtime | Queues |
|---|---|---|---|---|---|
| Refused / DNS / TLS / auth error | Postgres | in-process | policy §9 | polling | producers fall back inline where defined; reconcile resumes on reconnect |
| Command timeout / stall | same, ≤ 250 ms added, breaker opens | same | same | same | BullMQ reconnects |
| Memory full (`noeviction`) | cache writes fail softly | counters fail → in-process | acquire fails → policy | publish fails → polling | **alert**: enqueue fails |
| Eviction (cache DB) | miss → Postgres | n/a (not on cache DB) | n/a | n/a | n/a |
| Restart / failover | cold cache, rebuilt on demand | counters reset (acceptable; in-process backup) | leases lost → at most one duplicate run; money paths idempotent | reconnect + resubscribe | AOF restores jobs |

## 17. Memory, eviction, region, scaling (brief §42–46)

* `ops` data (queues, locks, limits, workflow state) needs `noeviction` + AOF; cache data wants LRU. One database with
  `noeviction` is acceptable while all cache keys carry TTLs and memory stays < 60 %; split at the threshold in the
  capacity plan.
* Redis and Supabase are both in ap-south-1; the VPS location is unverified (R0). A remote Redis hop is only worth it
  when it replaces more than one Postgres round trip or an external API call.
* Batch keys per request (`MGET`/pipeline); never one round trip per list item.

```mermaid
flowchart LR
  LB[nginx / load balancer] --> B1[backend 1] & B2[backend 2] & B3[backend n]
  B1 & B2 & B3 --> OPS[(Redis ops)]
  B1 & B2 & B3 --> PG[(Postgres)]
  B1 & B2 & B3 -. inv:* bus .- OPS
  WS1[ws-gateway 1] & WS2[ws-gateway 2] --> OPS
  T[tick leases: one runner per tick] --> OPS
  RL[rate limits + session revocation signals shared] --> OPS
```

Prerequisites before a second backend instance: shared rate-limit store, lock fallback switched to `none`/Postgres
lease, L1 invalidation bus, session-revocation signal for the 45 s customer/device session caches, sticky-free WS
(already: gateway is stateless per socket).
