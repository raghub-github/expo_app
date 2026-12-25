# Redis — TTL Matrix

TTLs are **starting values** to be tuned from hit-rate and staleness metrics after each stage. Jitter: ±10 % on
every TTL ≥ 60 s (±10 s for 60 s keys). Version-keyed values can live longer because a new version is a new key.

| Dataset | Key | Brief's candidate | Chosen start | Why | Correctness backstop |
|---|---|---|---|---|---|
| Public app config / assets | `config:app-assets:{app}` | 5–30 min | 15 min | admin uploads are rare and happen in the dashboard | TTL only (optional internal invalidate call later) |
| Categories | `config:categories:*:v{n}` | 10–60 min | 30 min | changes via admin only | version bump |
| Banners / ads | `config:banners:zone:*:v{n}` | 1–10 min | 5 min | campaigns start on schedule; 5 min lag acceptable | version bump on edit |
| Merchant metadata | `store:{id}:meta:v{n}` | 5–30 min | 30 min | version-keyed | version |
| Menu snapshot | `menu:snap:{storePk}:{catalogVersion}` | 5–15 min | 60 s (implemented) | version-keyed; the 60 s only bounds the popularity order (order counts) | version read before the load + checkout re-pricing |
| Menu version | — (no Redis marker) | — | L1 ≤ 5 s | Postgres fingerprint `getMenuVersion`, one indexed query | partnersite writes directly to Postgres, so only the database knows the current version |
| Item stock inside a snapshot | raw `out_of_stock_until` fields | — | — | effective stock computed per request | time-based expiry changes stock without a row update |
| Store availability | `store:{id}:avail` | 15–60 s | 15 s; overwritten by backend writers after commit | partnersite and dashboard write status directly to Postgres, so the TTL bounds their delay until they call the internal invalidate route (R4-05) | order placement re-checks Postgres |
| Geo pricing / rulesets | `pricing:ruleset:v{n}` | 1–10 min | body 24 h (immutable); version read from Postgres, L1 ≤ 5 s | versions are immutable | the dashboard bumps `billing_ruleset_version` in Postgres |
| Commission | `commission:store:{id}` | — | L1 30 s, Redis 5 min (implemented); never past the rule end or the next scheduled rule | database counter polled every 5 s drops display copies | money paths compare the entry with `cache_versions` on every use |
| Offer definitions | `offers:*:v{n}` | 30 s–5 min | 5 min | version bump on edit | redemption limits in Postgres |
| Search results | `search:*` | 15–120 s | 90 s, popular queries only | bounded cardinality | none needed (display) |
| Nearby store candidates | `stores:cand:*` | 30–120 s | 60 s | matches today's L1 | exact radius + status per request |
| Discovery route distances | `route:*` | 5–30 min | 10 min (as today), DB tier 30 min | keep current behaviour | fares use backend shortest route |
| Straight-line fallback route (provider timeout/outage) | in-process only | 60 s | 60 s, never Redis or database (F-33) | re-ask the provider after a minute | a fallback must not price a pair for the full TTL |
| Live rider location | `rider:{id}:loc` | 15–60 s | 30 s | presence expires if app stops sending | dispatch re-validates in Postgres |
| Active-order summary | `cust:{id}:active-orders` | 5–30 s | 30 s, rewritten on change | written after commit | poll falls back to Postgres |
| Tracking snapshot | `order:{id}:track` | — | 15 min after last write | rewritten on every status/location change | `seq` ordering |
| Server quotes | (not cached in Redis initially) | business expiry | n/a | quotes are recomputed; binding stored with the order | Postgres |
| OTP cooldown / windows | `rl:otp:*` | security policy | 60 s / 15 min / 1 h / 24 h (= today's env defaults) | unchanged policy | in-process fallback |
| API rate limit | `rl:ip:*` | — | 60 s window (= today's 1,200/min) | unchanged policy | in-process fallback |
| Session revocation signal | `sess:revoked:{sub}` | — | 45 s | equals the L1 session cache lifetime | Postgres session record |
| Tick lease | `lease:tick:*` | — | per tick (20 s – 5 min, as today) | unchanged | money paths idempotent |
| Force-assignment state | `dispatch:force:*` | — | 1 h (as today) | offer timeout logic | order stays with current rider on loss |
| Negative cache (unknown store/menu) | `…:∅` | — | 30 s | stops repeated misses | — |
| BullMQ completed / failed | queue internals | — | 24 h / 7 d (failed today: forever) | F-07 | Postgres records of business effects |
