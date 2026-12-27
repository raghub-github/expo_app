# Wave 3, workstream C: billing configuration, offer periods, OTP limiter

Branch `wave3/c-billing-otp`, rebased onto `main` c91cfd14 (includes #376 to #386).

Local evidence: Docker PostgreSQL 17 on 127.0.0.1:5433 and Redis 8 on 127.0.0.1:6380/9. Docker Desktop went down during the last step, so the last step ran without them (see §3). CI evidence: §6 (OTP and offer periods) and §7 (billing legacy path and billing tables in CI). Statement counts are exact. Latencies come from a 12 GB host with 0.4–3.5 GB free, so treat them as rough indications only.

| Task | What changed | State |
|---|---|---|
| C-01 ext | Extended golden bills: 114 recorded totals covering every implemented rule type | committed, tested |
| W7-01 | Version-checked billing configuration snapshot (migration 0670): 1 statement per bill in steady state | committed. In CI on real PostgreSQL: the snapshot suite, and the legacy path loading exactly the inputs main's loader loads (§7) |
| U-25 | Overnight merchant offer windows open across midnight and belong to the weekday on which they start | committed, tested |
| U-26 | Daily coupon and platform-offer caps reset at 00:00 Asia/Kolkata. Weekly, monthly and campaign caps are unchanged | committed, tested on real PostgreSQL |
| U-11 | One OTP send budget per phone across all apps (backend internal endpoint). HMAC keys with a 24 h cut-over. When Redis fails: the in-process limiter as in production today, or with `OTP_GUARD_DB_LEDGER=on` the database ledger (migration 0671), falling back to the in-process limiter if the ledger fails. Never unlimited, never a refusal of every send | committed. Ledger SQL, the Redis-down rule on real PostgreSQL with and without 0671, and 0671 apply/rollback/re-apply tested in CI (§6). Can deploy before 0671 (flag default off) |

## 1. W7-01: billing configuration snapshot

### Before

The following paths read the billing configuration on every bill:

- `computeBillForOrder` (quote, checkout bill and order placement);
- `listCheckoutBillOffers`;
- ride fares and parcel fares.

Each bill read `billing_ruleset_version` and used a per-process dataset copy, valid for up to 60 s, keyed by ruleset version, store, coupon code and service type. The order placement path used that copy as well. On a miss the whole configuration was reloaded. The pricing rules were also read twice more, for the delivery-charge gate and for the inactive-fee strike-through.

Only an explicit ruleset-version bump invalidated the copy. So a merchant offer edit, an override change or the coupon `used_count` could each be up to 60 s stale in a bill. The coupon was part of the cached copy.

### After

The new entry point is `loadBillingQuoteConfig` in `backend/src/modules/billing/billingQuoteConfig.ts`.

**Counters.** Migration 0670 adds two counters to `cache_versions`, reusing the 0661 table and function:

- `billing`: ruleset, rules and conditions, slabs, rate cards, tax configs and platform offers;
- `billing_store`: merchant offers, applicability, overrides and `merchant_menu_items.item_id`.

Triggers on every table the snapshot reads move these counters, whichever app does the writing.

**Reads per bill.** Each bill reads both counters in one indexed statement. That statement replaces the ruleset-version read. It also re-reads `budget_used` for the platform offers that have a budget. A snapshot is used only when it was built for exactly those counter values. Otherwise it is rebuilt, and only one rebuild runs at a time in each process.

**Hot counters.** Three columns never move the version: `billing_platform_offers.budget_used`, `merchant_offers.current_uses` (billing does not use it) and `updated_at`. Row-level triggers with a `WHEN` clause compare the rest of the row and ignore those columns. A redemption therefore takes no lock on the counter row.

**Read on every request, never cached:**

- the typed coupon, so `used_count` is always fresh;
- merchant offer windows, checked against the request clock;
- per-customer usage;
- the bill itself.

**Kill switch and fallbacks.** `BILLING_CONFIG_SNAPSHOT=off` restores the previous behaviour, as does a missing 0670 (re-checked every 60 s). `useCache:false` callers still read uncached. Redis is not used, because the snapshot is L1 only.

**Refactor.** `billing.repository.ts` now shares its row mappers and loaders between the previous loader and the snapshot. The previous loader sends the same statements in the same order as before.

### Measurements

Method: `backend/test-support/billing-config-bench.ts`, 40 iterations, food quote configuration block and ride fare.

- Statements are counted in-process through the postgres.js `debug` hook, so the counts are exact.
- The "previous" rows replay the old code call for call. They ran in the same process and run as the new rows (MemFree 3.2 GB), so the comparison is like for like.
- An earlier run on the original HEAD files gave the same statement counts: 14 / 3 / 15 / 3 / 14 / 10 / 1.

| Path | Statements, previous code | Statements, snapshot | p50 previous | p50 snapshot |
|---|---|---|---|---|
| Food bill, steady state (previous: 60 s cache hit) | 3 | **1** | 4.86 ms | 1.83 ms |
| Food bill with a typed coupon, steady state | 3 (coupon from the cache, up to 60 s stale) | **2** (fresh coupon) | 4.81 ms | 9.82 ms |
| Food bill after a configuration change (previous: cache miss) | 14 | 12 | 54.62 ms | 21.96 ms |
| Food bill, a rule written before every request | 14 | 9 | n/a | 15.73 ms |
| Food bill, `useCache:false` | 14 | 14 (unchanged) | 49.13 ms | 49.57 ms |
| Ride fare, steady state (previous: cache hit) | 1 | 1 | 3.32 ms | 2.34 ms |
| Ride fare after a change (previous: cache miss) | 10 | 9 | 38.14 ms | 12.91 ms |

The previous 3-statement "hit" path could serve configuration up to 60 s old. The new 1-statement path is always current.

### Tests

- `billingQuoteConfig.pg.test.ts` on real PostgreSQL: **10/10 pass**. It covers:
  - field-for-field parity with the previous loader for FOOD, GROCERY, a synthetic service, RIDE and PARCEL, cold and warm;
  - the coupon read per request;
  - statement counts (1 in steady state, 2 with a coupon);
  - triggers: 12 kinds of configuration write move the counters, and hot counters do not;
  - a rule written between two quotes is seen; uncommitted writes are not;
  - fresh `budget_used`;
  - offer windows following the clock;
  - Redis down;
  - missing migration and the kill switch;
  - two backend processes.
- Golden bills `billing.golden.test.ts` and `billing.golden.extended.test.ts`: **5/5 pass** under each of UTC, Asia/Kolkata and America/Los_Angeles. The fixtures are byte-identical (`git diff` empty).
- `migration-data-api-guard.test.ts`: **4/4 pass**.
- 0670 was applied locally, rolled back (0 triggers left, only the commission counter row), re-applied, and re-run (idempotent).
- Backend `tsc --noEmit`: pass.
- `billingLegacyEquivalence.pg.test.ts` (CI, both phases): with the snapshot unused, the loaded bill inputs equal main's loader's. See §7.

## 2. U-25 and U-26: offer periods (owner decisions of 2026-12-23)

### U-25: overnight windows (`merchantOfferSchedule.ts`)

A window whose start is later than its end, such as 22:00–02:00, is now open from 22:00 until 02:00:59 the next morning. Before this change such a window never opened.

The window belongs to the weekday on which it starts. Take a Monday-only 22:00–02:00 offer:

- it applies on Monday at 23:00 and on Tuesday at 01:00;
- it does not apply on Monday at 01:00 (that is Sunday's window) or on Tuesday at 23:00.

Same-day windows are unchanged.

### U-26: daily caps

Daily caps now reset at local midnight in `BUSINESS_TIME_ZONE` (default Asia/Kolkata). This covers:

- the coupon "day" (`couponUsagePeriodStarts`);
- the platform offer `max_uses_per_day`, both in the SQL count and in the placement re-check (`countPlatformOfferPeerUsages`).

Before this change the day started at 00:00 UTC, which is 05:30 IST. Weekly caps (Sunday, UTC), monthly and yearly caps (UTC), lifetime caps and campaign caps are unchanged.

### Conflict check

I found no conflicting documented commercial rule in `docs/` or in the dashboard help texts ("Once Per Day", "Daily / user"). Display code that this workstream does not own disagrees with U-25 (question 2 in section 5).

### Tests

- `merchantOfferSchedule.test.ts` + `usageCapPeriods.test.ts`: **22/22 pass** under each of the three server time zones.
- `usageCapPeriods.pg.test.ts` on real PostgreSQL: **2/2 pass**. It covers:
  - uses at 05:00 and 06:00 IST counting as the same day;
  - a new day at 00:10 IST;
  - weekly, monthly and yearly counts and the SQL month unchanged.
- Golden bills byte-identical (see §1).

## 3. U-11: one OTP send budget per phone across every app

### Before

Each web app had its own non-atomic Redis counters on the legacy keys `otp:send:*:<10 digits>`: unprefixed, with the phone in clear text, and an in-process fallback. The affected paths were:

- cxsite public OTP;
- partnersite Supabase Send-SMS hook and staff OTP;
- dashboard merchant-action OTP.

The backend used one atomic limiter, and fell back to an in-process limiter when Redis failed. That fallback is per replica, so the budget multiplied with the number of replicas. Once `REDIS_KEY_HMAC_SECRET` was set, the backend would no longer have seen the web apps' keys.

### After

**Backend endpoint** `POST /v1/auth/internal/otp-send-guard` (`otpGuardInternal.routes.ts`):

- The `x-gm-otp-guard-secret` header is compared in constant time with `OTP_GUARD_INTERNAL_SECRET`, which must be at least 32 characters.
  - If the backend has no secret configured, the endpoint answers 503.
  - A missing or wrong secret gets 401 and consumes no budget.
- The endpoint runs the same `checkAndRecordOtpSend` as the backend's own OTP paths.
- The phone is never logged or echoed, and responses carry `cache-control: no-store`.

**HMAC identifiers.** With `REDIS_KEY_HMAC_SECRET` set (server only), the phone never appears in a Redis key: keys look like `rl:otp:{hmac}:…`.

**Cut-over reads.** For 24 h after the HMAC switch, the guard also reads the legacy keys: both the backend's prefixed names and the web apps' unprefixed names.

- A live legacy cooldown blocks the send.
- Legacy window and day counts reduce the caps.
- `OTP_GUARD_LEGACY_KEYS=off` ends the cut-over.

**When Redis fails** (outage or open circuit), the limit is never dropped and sends are never all refused (owner rule):

- `OTP_GUARD_DB_LEDGER` unset or `off` (default): the in-process limiter enforces the same caps, per replica. This is the production behaviour before U-11, so the backend can deploy before 0671.
- `OTP_GUARD_DB_LEDGER=on` (after 0671 is applied and `REDIS_KEY_HMAC_SECRET` is set): the same caps are served from the PostgreSQL ledger `otp_send_ledger` (`otpSendDbLimiter.ts`, migration 0671), shared by every replica.
  - The phone is stored as an HMAC only.
  - Windows are rolling.
  - Each check is one short transaction, serialised per phone by an advisory lock.
  - Old rows are purged.
- If the ledger cannot decide (table missing, database error, no HMAC secret), the in-process limiter decides.
- Each fallback is logged once per failure streak, without the phone. It is never silent.

An earlier version refused every send when the ledger could not decide. With Redis down and 0671 not applied, that would have stopped all OTP logins. It was replaced by the rule above (`otpSendGuard.redisDown.pg.test.ts` proves it on real PostgreSQL, §6).

**Web apps.** `cxsite/lib/server/otpGuardBackend.ts`, `partnersite/src/lib/auth/otp-guard-backend.ts` and `dashboard/src/lib/otp-guard-backend.ts` are byte-identical:

- Server code only. Nothing in them is `NEXT_PUBLIC_`/`EXPO_PUBLIC_`, so neither secret nor any Redis credential reaches a browser or mobile bundle.
- The secret is only sent over https, or over plain http to localhost, 127.0.0.1, [::1] or a single-label Docker service name.
- Timeout is 2 s by default.
- Outcomes:
  - `decided`: the backend's answer is used;
  - `unreachable` (network error, timeout, 5xx, 401, 503 or a malformed reply): the send is **refused** (`otpGuardFailClosed`). No per-app count is kept that could multiply the budget;
  - `unconfigured`: the previous behaviour, unchanged until the variables are set.
- The cxsite per-IP cap still applies first.

**Not changed.** Dashboard login, Coredash and rider-web send OTPs through Supabase `signInWithOtp`. Those SMS go through the Send-SMS hooks, which are already guarded: backend `/v1/auth/supabase-send-sms` and partnersite `/api/auth/send-sms`.

### Environment variables (names only)

| Where | Name | Notes |
|---|---|---|
| backend | `OTP_GUARD_INTERNAL_SECRET` | 32 or more random characters; same value in the web apps |
| backend | `REDIS_KEY_HMAC_SECRET` | existing (R1-03); HMAC keys in Redis and the ledger. Without it the ledger cannot decide and the in-process limiter is used |
| backend | `OTP_GUARD_DB_LEDGER` | **new**, default off (in-process limiter while Redis fails, as today). `on` only after 0671 and `REDIS_KEY_HMAC_SECRET` |
| backend | `OTP_GUARD_LEGACY_KEYS` | optional, default on; `off` 24 h after `REDIS_KEY_HMAC_SECRET` is set |
| backend | `OTP_SEND_MIN_INTERVAL_SEC`, `OTP_SEND_15M_CAP`, `OTP_SEND_1H_CAP`, `OTP_SEND_DAILY_CAP` | existing (60 s, 3, 5, 15) |
| cxsite, partnersite, dashboard | `OTP_GUARD_BACKEND_URL` | backend base URL (https, or http to a Docker service name) |
| cxsite, partnersite, dashboard | `OTP_GUARD_INTERNAL_SECRET` | server env only |
| cxsite, partnersite, dashboard | `OTP_GUARD_TIMEOUT_MS` | optional, default 2000 |
| backend | `BILLING_CONFIG_SNAPSHOT` | W7-01 kill switch, default on |

### Release order

Every new behaviour is off until its variable is set, so the code can deploy in any order. Recommended order:

1. Apply 0671 (and 0670 for W7-01).
2. Deploy the backend with `OTP_GUARD_INTERNAL_SECRET` (32 or more random characters).
3. Check the endpoint from each web app's host: a 200 with `allowed`.
4. Set `OTP_GUARD_BACKEND_URL` and `OTP_GUARD_INTERNAL_SECRET` on cxsite, partnersite and dashboard, then redeploy them.
5. Set `REDIS_KEY_HMAC_SECRET` on the backend.
6. Optional, once 0671 is applied and step 5 is done: set `OTP_GUARD_DB_LEDGER=on` on the backend.
7. 24 h after step 5, set `OTP_GUARD_LEGACY_KEYS=off`.

Rollback:

- web app: unset `OTP_GUARD_BACKEND_URL` and it uses its previous limiter again;
- ledger: unset `OTP_GUARD_DB_LEDGER`.

Note on step 4: once a web app is configured, an unreachable backend stops that app's OTP sends. This is fail closed by design. Do step 3 first.

### Tests

**Without Docker, after the final change (Redis-down rule, `OTP_GUARD_DB_LEDGER`):**

| Test | Result |
|---|---|
| backend `otpSendGuard.test.ts` + `otpSendGuard.concurrent.test.ts` + `otpRequestAutomatedClient.route.test.ts` + `otpSendDbLimiter.test.ts` | **31/31 pass** |
| backend `otpGuardInternal.routes.test.ts` (Fastify inject plus real HTTP through all three web clients) | **12/12 pass** |
| partnersite `sms-send-guard.test.ts` + `otp-guard-backend.test.ts` | **12/12 pass** |
| cxsite `otpSendGuard.central.test.ts` + `review-sms-bypass.test.ts` | **7/7 pass** |
| `migration-data-api-guard.test.ts` (includes 0671) | **4/4 pass** |
| backend `tsc --noEmit` | pass |
| cxsite, partnersite, dashboard: changed files typechecked with each app's own tsconfig | pass |

The route tests cover:

- unauthenticated callers: no header, empty, wrong or padded secret, all 401, with no budget used;
- a backend without a secret: 503;
- one budget across cxsite, partnersite and dashboard;
- a concurrent burst: exactly 1 send allowed;
- real Redis unreachable (closed port) with no ledger, flag unset and on: the first send is allowed, the same phone is then limited, another phone is allowed;
- a silent backend: client timeout;
- the https-only rule for the secret.

**On real Redis, before Docker went down (code identical apart from the Redis-failure path):**

- `otpSendGuard.cutover.redis.test.ts`: **8/8 pass**. It covers:
  - legacy keys with a TTL;
  - HMAC keys with no digits;
  - legacy cooldown across the switch;
  - legacy counts reducing the caps;
  - 1 s expiry;
  - the web apps' unprefixed keys;
  - `OTP_GUARD_LEGACY_KEYS=off`;
  - concurrent bursts.

**Not run locally (Docker down), run in CI instead (§6):**

- `otpSendDbLimiter.pg.test.ts`: the ledger SQL, rolling windows, HMAC-only storage, and 10 concurrent connections giving exactly 1 allowed. **4/4 pass** in CI after the pending migrations.
- Applying 0671, rolling it back, re-applying it and applying it again: done in CI without error.
- `otpSendGuard.cutover.redis.test.ts` on the final code: **8/8 pass** in CI on real Redis 8.

## 4. Sabotage runs

For each safeguard: break it, see the test fail, restore the file, and compare it with `cmp` (all identical).

**Local runs, on the code before the Redis-down rule** (S10 and S11 guarded the earlier refuse-all design; see the CI runs below for the current rule):

| # | Safeguard broken | Test run | Result |
|---|---|---|---|
| S1 | Snapshot key ignores the version counter | billingQuoteConfig.pg | 3 fail: rule written between quotes, offer windows, two processes |
| S2 | Budget counter moves the version (extra statement trigger on `billing_platform_offers`) | billingQuoteConfig.pg "triggers" | fails; trigger dropped afterwards (0 left) |
| S3 | Overnight window judged on the calendar day | merchantOfferSchedule | 2 fail (weekday of start, three server zones) |
| S4 | Coupon day back to 00:00 UTC | usageCapPeriods | 3 fail |
| S5 | Platform offer day back to 00:00 UTC | usageCapPeriods | 2 fail |
| S6 | Legacy counts no longer reduce the caps | otpSendGuard unit | 1 fail |
| S7 | Legacy cooldown ignored | otpSendGuard.cutover.redis (real Redis) | 3 fail |
| S8 | Internal route accepts any secret of the right length | otpGuardInternal.routes | 1 fail (unauthenticated caller) |
| S9 | Web client sends the secret over plain http to any host | otpGuardInternal.routes (partnersite copy) | 1 fail |
| S10 | Redis failure goes back to the per-process limiter (superseded: this is now the flag-off behaviour) | otpSendGuard unit + routes | 3 fail |
| S11 | Ledger failure allows the send (fail open) | otpSendGuard unit + routes | 2 fail |
| S12 | partnersite: unreachable backend falls through to its own limiter | partnersite otp-guard-backend | 1 fail |
| S13 | cxsite: unreachable backend falls through to its own limiter | cxsite otpSendGuard.central | 1 fail |
| S14 | Ledger decision ignores the cooldown | otpSendDbLimiter unit | 2 fail |

**CI runs, on the current code** (`workflow_dispatch` on throwaway `wave3/c-sab-*` branches, each one commit with one file changed; every file restored and checked with `cmp` and `git diff`, all identical; the branches were deleted afterwards). L1b is based on 22f3e320. The others are based on 9edb2a3d, whose backend differs from 22f3e320 only in `otpSendDbLimiter.pg.test.ts`.

| # | Safeguard broken | Run(s) | Failed step | Result |
|---|---|---|---|---|
| L1 | Ledger: per-phone advisory lock removed | 52075545378 | — | **passed: the concurrency test could not see it** (connections opened one after another). The test now forces the overlap with a lock barrier |
| L1b | Same, against the strengthened test | 52086591647 | after the migrations | 1 fail: "exactly one of ten overlapping sends is allowed" |
| L2 | Ledger: allowed send not recorded | 52075555173 | after the migrations | 3 fail: ledger cooldown, ledger concurrency, Redis-down "0671 applied, across replicas" |
| L3 | Redis down and ledger failing: every send refused (the earlier design) | pg 52075577949, int 52075667271 | pg before the migrations (0671 absent); int OTP guard | pg 1 fail ("flag on, 0671 absent"); int 2 fail (unit and real-Redis route, flag on) |
| L4 | Redis down and ledger failing: every send allowed | pg 52075594869, int 52075675651 | pg before the migrations; int OTP guard | pg 1 fail ("hammered 8 times gets exactly 1 SMS"); int 2 fail |
| L5 | `OTP_GUARD_DB_LEDGER` defaults to on | pg 52075609547, int 52075684348 | pg after the migrations; int OTP guard | pg 1 fail (ledger written while unset); int 2 fail (parsing, ledger never called) |
| L6 | Redis down, flag off: limit dropped | pg 52075619108, int 52075689856 | pg before the migrations; int OTP guard | pg 1 fail; int 3 fail (unit and real-Redis route) |
| T1 | Overnight window judged on the calendar day | 52075631974 | three-zone unit | 2 fail (weekday of start; same rule on UTC, IST and LA servers) |
| T2 | Overnight window end minute exclusive (closes 02:00, not 02:00:59) | 52075639049 | three-zone unit | 4 fail |
| T3 | Coupon daily cap back to 00:00 UTC | 52075647473 | three-zone unit | 3 fail |
| T4 | Platform-offer daily cap at the server's local midnight | 52075656471 | after the migrations | 1 fail (daily count around IST midnight on real PostgreSQL) |

## 5. Open questions (current behaviour kept)

Nothing below was changed. Each stays as it is in production until the owner decides.

1. **Longer caps in IST.** Weekly, monthly and yearly coupon caps, and monthly platform-offer caps, still use UTC periods. So a week starts on Sunday at 05:30 IST and a month on the 1st at 05:30 IST. Should they start at midnight IST, as the daily caps now do?
2. **Merchant offer screens and overnight windows.** The backend now treats a 22:00–02:00 window as one window that belongs to the day it starts (owner decision U-25). The offer screens still show it against the calendar day: partnersite `offer-lifecycle.ts`, the merchant app and the dashboard. Should the screens follow the backend rule? Until they do, a Sunday-only 22:00–02:00 offer may look inactive on the screen at 01:00 on Monday while the backend still applies it (not checked in the screen code).
3. **SMS from `/api/share-app-link` (cxsite).** It sends a plain SMS with an app link, not an OTP, and has only a per-IP limit kept in memory. Should it get a per-phone limit, and should that limit be separate from the OTP budget?
4. **Web app cannot reach the backend.** Once a web app is pointed at the central limiter (`OTP_GUARD_BACKEND_URL` set), it refuses OTP sends while the backend is unreachable, so one phone cannot get a separate budget per app. The other choice is to fall back to that app's own limiter, which keeps logins working but lets a phone get up to one budget per app during the outage. Which do you want? This only applies after step 4 of the release order.
5. **Turning on the database ledger.** With `OTP_GUARD_DB_LEDGER` off, a Redis outage limits each backend replica separately (as today). With it on, one limit holds across replicas. Turn it on after 0671 and the HMAC secret?
6. **Coupon weekday and time-slot rules across midnight.** These are unchanged; no decision was given.
7. **OTP verify attempts.** Verify-attempt limits are still per app. Only sends were centralised.
8. Findings from the golden-bill work, not changed:
   - discount line amounts are unrounded (for example 43.599999999999994);
   - `computeBillForParcel` does not pass `completedParcelCount`, so parcel FREE_FIRST_N never applies through it;
   - platform-offer eligibility helpers use the wall clock instead of `ctx.now`;
   - MANUAL dynamic rules are always active inside their window.
9. `billing_store` is one global counter. A merchant offer edit in any store makes every store snapshot reload on that store's next bill (3 statements per store and instance). Per-store counters would need one row per store.
10. `TaxConfigRow.id` is a string at runtime (raw query) while the type says number. This was already so before; it is noted here only.
11. **Coupon tables in CI (with CI-B1b).** CI cannot build `billing_discounts` as the code reads it: `coupon_config` and `billing_discount_usages` come from backend 0496 (dashboard 0486), which needs the `geo_pricing_level` type of dashboard 0170, and 0170 needs the India Post tables that no migration creates (workstream B's CI-B1b). CI leaves the coupon tables out (§7). Until that is decided, these stay skipped in CI: the typed-coupon tests of `billingQuoteConfig.pg.test.ts` and `billingLegacyEquivalence.pg.test.ts`, the coupon statement count, and the coupon half of `usageCapPeriods.pg.test.ts`. They ran locally before (§1, §2), except the new equivalence coupon case, which has not run anywhere.
12. **0466 enum labels in CI.** Backend 0466 adds the WAITING_FEE, NIGHT_FEE, TOLL_FEE and SERVICE_FEE tax bases and the waiting, night, toll and service tax groups. It also alters `service_payout_rules`, which the CI baseline lacks, so CI does not apply it and those labels are absent there. No CI test uses them. Should CI get `service_payout_rules` from its migration so 0466 can run?

## 6. CI wiring and CI evidence

Wired on this branch (the coordinator allowed these three files for this task):

- `backend/test-support/pg-ci/pending-migrations.txt`: `0670_billing_config_cache_versions.sql`, then `0671_otp_send_ledger.sql`.
- `.github/workflows/pg-integration.yml`:
  - "Tests on the current production schema" (0671 absent): `otpSendGuard.redisDown.pg.test.ts`;
  - "Tests after the pending migrations": `billingConfigVersions.pg.test.ts`, `billingQuoteConfig.pg.test.ts`, `usageCapPeriods.pg.test.ts`, `otpSendDbLimiter.pg.test.ts`, `otpSendGuard.redisDown.pg.test.ts`;
  - three-zone unit step: `billing.golden.extended.test.ts`, `usageCapPeriods.test.ts` (`merchantOfferSchedule.test.ts` was already there);
  - path filters for the billing snapshot, usage-cap, platform-offer usage and OTP ledger files.
- `.github/workflows/integration.yml`, Redis job:
  - backend step: `otpSendGuard.test.ts`, `otpSendGuard.concurrent.test.ts`, `otpRequestAutomatedClient.route.test.ts`, `otpSendDbLimiter.test.ts`, `otpGuardInternal.routes.test.ts`, `otpSendGuard.cutover.redis.test.ts`;
  - web step: partnersite `sms-send-guard.test.ts`, `otp-guard-backend.test.ts`; cxsite `otpSendGuard.central.test.ts`, `review-sms-bypass.test.ts`;
  - path filters for the OTP files of the backend and the three web apps.

**Billing tables in CI.** At first the frozen baseline had none of the billing configuration tables, so `billingQuoteConfig.pg.test.ts` and the coupon half of `usageCapPeriods.pg.test.ts` skipped in CI. They are now built from their version-controlled migrations and run; see §7. The tables below and the 22f3e320 runs are from before that change.

**Runs on 22f3e320** (rebased onto `main` cee8890d; `workflow_dispatch`, no secrets, nothing deployed). Later commits change only this document:

| Workflow | Run | Result |
|---|---|---|
| pg-integration | 52086568032 | success |
| integration | 52086583213 | success |

Earlier green runs: 52056196584 and 52056203154 on 922f39e4, 52075113154 and 52075117483 on 9edb2a3d.

pg-integration, per step:

| Step | Tests | Pass | Fail | Skipped |
|---|---|---|---|---|
| Tests on the current production schema (0671 absent) | 40 | 36 | 0 | 4 (3 existing, plus the "0671 applied" Redis-down case) |
| Financial-rule worker outbox (before) | 25 | 25 | 0 | 0 |
| Outbox relay (before) | 3 | 3 | 0 | 0 |
| Apply pending migrations (0661, 0662, 0663, 0670, 0671): apply, rollback, re-apply, apply again | — | ok | — | — |
| Tests after the pending migrations | 64 | 62 | 0 | 2 (the coupon test, schema; the "0671 absent" Redis-down case) |
| Financial-rule worker outbox (after) | 6 | 6 | 0 | 0 |
| Price and business-time unit tests, each of UTC, Asia/Kolkata, America/Los_Angeles | 211 | 211 | 0 | 0 |
| Backend cache unit tests | 51 | 51 | 0 | 0 |

This workstream's pg suites:

- `otpSendGuard.redisDown.pg.test.ts` (Redis failing, real guard, real ledger, real PostgreSQL):
  - before the migrations: "flag unset" and "flag on, 0671 absent (42P01)" pass;
  - after them: "flag unset" and "flag on, 0671 applied, across replicas" pass;
  - each case hammers one number (exactly 1 SMS) and gives fresh numbers their first SMS;
- `otpSendDbLimiter.pg.test.ts`: 4/4, with the concurrency case now forced by a lock barrier;
- `billingConfigVersions.pg.test.ts`: 5/5;
- `usageCapPeriods.pg.test.ts`: 1/1 run, 1 skipped (coupon);
- `billingQuoteConfig.pg.test.ts`: suite skipped (schema).

integration (Redis job), per step:

| Step | Tests | Pass | Fail | Skipped |
|---|---|---|---|---|
| @gatimitra/redis on real Redis | 26 | 26 | 0 | 0 |
| @gatimitra/queue on real Redis | 10 | 10 | 0 | 0 |
| Backend, Redis-backed money paths | 6 | 6 | 0 | 0 |
| Backend, OTP send guard (31 unit + 12 route + 8 real-Redis cut-over) | 51 | 51 | 0 | 0 |
| Web apps, OTP guard clients (12 partnersite + 7 cxsite) | 19 | 19 | 0 | 0 |

**Local builds** (memory-tight host, one heavy job at a time):

- partnersite `next build` (Next 16, with its TypeScript check): pass;
- cxsite `next build`: pass. It needs the `NEXT_PUBLIC_*` variables at build time; inert values on an unresolvable `.invalid` host were used. A value containing "placeholder" selects cxsite's own stub client, so two build-time routes fail;
- the 105 cxsite browser chunks contain none of `OTP_GUARD`, `INTERNAL_SECRET`, `REDIS_URL`, `REDIS_PASSWORD` or the guard module names;
- dashboard: changed files typechecked with its tsconfig. The full dashboard build needs about 8 GB and runs in its deploy workflow only.

Not edited: `schema.sql`, `tables.txt`. `baseline-migrations.txt` gained the billing migrations (§7). Move 0670 and 0671 to `baseline-migrations.txt` once they are applied in production.

## 7. Billing legacy path and billing tables in CI (review of #385)

Review finding: `billing.repository.ts` changes about 770 lines on the money path, and the real-PostgreSQL billing suites skipped in CI. The golden bills test the computation, not the database loading.

### Legacy path = main's loader

The legacy path runs when 0670 is absent, when `BILLING_CONFIG_SNAPSHOT=off`, or when a caller passes `useCache:false`. It calls this branch's refactored load and map functions, not main's unchanged code. `billingLegacyEquivalence.pg.test.ts` therefore runs main's loader and this branch's legacy path on the same database and deep-compares what they load.

**Main's loader.** `backend/test-support/billing-main-loader/billing.repository.main.ts` is main's `billing.repository.ts` (git blob 9f43e0e1, the same from 78e4198a to c91cfd14). Only its six relative import paths are rewritten for the folder. The first test undoes the rewrites and checks the git blob hash, so the copy cannot drift. The modules it imports are identical on this branch and on `main` (`git diff origin/main` is empty for `config/env.ts`, `db/client.ts`, `db/schema.ts`, `billing/types.ts`, `billing/billingRuleSelection.ts` and `billing/checkoutCouponConfig.ts`).

**Synthetic configuration** (removed afterwards):

- pricing rules for FOOD, GROCERY, RIDE, PARCEL (one written in lower case), ALL and a synthetic type;
  - charge rules (platform fee, delivery, small order, surge, convenience, fee, packaging), a discount, a rider tip (formula key) and tax rules;
  - conditions of four kinds;
  - inactive fee rules, an inactive delivery rule that switches FOOD delivery off, an inactive tax rule;
  - a hidden rule, a merchant-owned rule, a charge subtype;
  - a tie on `charge_order_key`;
- tax configs linked to rules for several services, with and without a tax group;
- active and inactive delivery slabs, packaging slabs and rate cards (one rate card with a surge of 0, which maps to 1);
- platform offers: every column set on one (geo and merchant id lists with invalid entries, budgets, caps, co-funding), an ALL offer, a rider offer, an inactive one;
- merchant offers on two stores:
  - three that load: one with applicability rows and metadata ids, one scheduled with a null display priority, one with every column set (weekdays, time window, caps, category applicability);
  - four that must not load: expired, inactive, disabled, another store's;
- per-user offer usage (one reversed use), billing overrides, the ruleset version row.

**Compared, field for field.** For FOOD, GROCERY, RIDE, PARCEL, the synthetic type and `"parcel "`, each with the seeded store and with store 0, these main functions:

- `loadBillingDatasetUncached`;
- `isDeliveryFeeChargeEnabled`;
- `loadInactiveFeeRules` (compared as multisets: its query has no ORDER BY);
- `getRulesetVersion`.

They are compared against:

- this branch's repository functions, called directly;
- `loadBillingQuoteConfig` on the legacy path: uncached (`legacyCache:false`), with `useCache:false`, and through the 60 s cache, cold and warm;
- with and without a customer id (per-user offer usage).

**Cases:**

- snapshot switched off (both phases);
- 0670 absent: before the pending migrations there is no `cache_versions` table at all, as in production today. After them the counters are deleted and restored;
- the env GST lines on delivery and packaging;
- a ruleset version bump reaching the 60 s cache, and a missing ruleset row reading as 1;
- after 0670, the snapshot compared with main's loader as well;
- the typed coupon (active, lower-case code, another service, inactive, unknown). This one is skipped in CI with the reason named (below).

The first test asserts that main's loader really returns the seeded rows, so the comparison is not empty = empty.

### Billing tables in CI, from version-controlled migrations

- `baseline-migrations.txt` now accepts `dashboard/drizzle/<name>` entries as well as bare names, which mean `backend/drizzle`.
  - `migration-list.mjs` resolves the list for the workflow.
  - It stops the job, naming the entry, when a file is missing, listed twice, outside those two folders, or not a migration name.
  - `migration-list.test.mjs` (7 tests) runs first in CI.
- Listed in release order:
  - dashboard 0160, 0161, 0163, 0166, 0168 and 0169;
  - backend 0177, 0179, 0181 and 0230.
  - The backend copies of 0177, 0179 and 0181 are used. The dashboard copies are identical apart from one comment.
- Left out:
  - the seed migrations;
  - 0466: it alters `service_payout_rules`, which the baseline lacks (question 12 in §5);
  - the coupon tables (question 11 in §5). 0160 creates `billing_discounts` and 0163 alters it, but `coupon_config` and `billing_discount_usages`, which the code reads, come only from 0486/0496, and those need dashboard 0170's `geo_pricing_level` (CI-B1b).
    - Partial build: the first attempt kept 0160's `billing_discounts` without `coupon_config`. main's 0667 then failed on it (its trigger lists `coupon_config`).
    - Now `apply-baseline.sh` drops that partial table right after the baseline list (no CASCADE), and 0186 (`billing_discounts` only) is not listed.
- `backend/test-support/pg-ci/apply-baseline.sh` applies the list and the left-out step for all three schema builders: `pg-integration.yml`, `backend-full-suite.yml` and the e2e stack (`backend/test-support/e2e/stack.sh`, used by `e2e-isolated.yml` and `load-test.yml`). The e2e stack then creates `billing_discounts` and `billing_discount_usages` from its `schema.ts` gap fill, as it did before.
- `backend-full-suite.yml` lists this workstream's real-PostgreSQL files in the same phases as `pg-integration.yml`.
- Not written: no migration from production's catalog, no change to `schema.sql`.

**Structure check.** The CI-built tables were compared with production's structure using a read-only catalog (coordinator, 2026-12-27). The catalogs and the comparison are kept outside the repository.

### CI runs

Pull-request runs on 3308ede5 (rebased onto `main` c91cfd14; `pull_request`, no secrets, nothing deployed). Later commits change only documentation.

| Workflow | Run | Result |
|---|---|---|
| ci | 52094655228 | success |
| pg-integration | 52094655259 | success |
| integration | 52094655321 | success |

pg-integration, per step:

| Step | Tests | Pass | Fail | Skipped |
|---|---|---|---|---|
| Migration list loader | 7 | 7 | 0 | 0 |
| Load schema: bootstrap, frozen baseline, baseline list with the billing migrations, coupon tables dropped | — | ok | — | — |
| Tests on the current production schema (0670 and 0671 absent) | 61 | 55 | 0 | 6 |
| Financial-rule worker outbox / outbox relay (before) | 25 / 3 | 25 / 3 | 0 | 0 |
| Apply 0661, 0662, 0663, 0666, 0667, 0670, 0671: apply, roll back, re-apply, apply again | — | ok | — | — |
| Tests after the pending migrations | 135 | 130 | 0 | 5 |
| Financial-rule worker outbox (after) | 6 | 6 | 0 | 0 |
| Price and business-time unit tests, each of UTC, Asia/Kolkata, America/Los_Angeles | 211 | 211 | 0 | 0 |
| Backend cache unit tests | 51 | 51 | 0 | 0 |
| Order channel and ETA access unit tests | 23 | 23 | 0 | 0 |

Billing suites:

- `billingLegacyEquivalence.pg.test.ts`:
  - before the migrations: the pinned-copy check and 5 cases pass. 2 are skipped: the typed coupon (coupon tables left out) and the snapshot case (0670 not applied);
  - after them: the pinned-copy check and 6 cases pass, including the snapshot compared with main's loader. 1 is skipped: the typed coupon.
- `billingQuoteConfig.pg.test.ts` (after): 9 pass, 1 skipped (typed coupon). Before this change the whole suite was skipped in CI.
- `usageCapPeriods.pg.test.ts` (after): the platform-offer half passes; the coupon half is skipped.
- `billingConfigVersions.pg.test.ts` (after): 5/5.
- 0670 now also installs its triggers on the rule, slab, rate card, tax and override tables in CI. Its rollback and re-apply ran with them.

The other skips are as before:

- before the migrations: the "0671 applied" Redis-down case, and three existing cases (two U-34 ticket cases, one 0663 case);
- after them: the "0671 absent" Redis-down case and a Redis L2 case without Redis;
- also skipped after them: main's item options and featured offers suites (CI-B1a, CI-B1b).

integration: unit 41 + 5, `@gatimitra/redis` 26, `@gatimitra/queue` 10, money paths 6, OTP send guard 51, web OTP clients 19. All pass.

Earlier green pg-integration runs during this work: 52093067070 (d7ede9ba, on 0aa805a3). The first attempts failed and were fixed:

- 52091903073: a seed hit the per-store menu item name index;
- 52092500192: the partial `billing_discounts` broke 0667.

### Sabotage (CI, throwaway branches, deleted afterwards)

Each run is one commit on top of d7ede9ba, changing one file. Afterwards the working files were checked against `HEAD` (`git diff --quiet` and `cmp`): identical.

| # | Safeguard broken | Run | Failed step | Result |
|---|---|---|---|---|
| A1 | Legacy equivalence: a rate card surge of 0 no longer maps to 1, in the row mapper the legacy path and the snapshot share | 52093956549 | before the migrations | 3 fail, all in `billingLegacyEquivalence`: "switch off", "0670 absent" and "env GST", each first at "RIDE … dataset" |
| A2 | Snapshot version check: the snapshot key ignores the `billing` counter | 52093961775 | after the migrations | before the migrations green (47 pass); after them 3 fail in `billingQuoteConfig`: "a rule written between two quotes" ("next quote sees the committed change"), "merchant offer windows" ("same as a direct read"), "two backend processes" ("process B, next call") |

A1 breaks the snapshot and the legacy path in the same way. The suite that compares the snapshot with the legacy path uses that mapper on both sides, so only the comparison with main's loader can see this kind of change.
