# GatiMitra — Performance Before / After

Date: 2026-12-28. Rule: only measured or exactly derived numbers. Nothing here is a load test, and nothing claims a user-count capacity.

Each row is labelled:
- **measured (prod, read-only)**: from production with GET requests or read-only SQL;
- **derived from code**: exact arithmetic on the poll intervals in the code;
- **NOT VERIFIED**: needs a device or a deploy that has not happened.

## 1. Store images (customer app)

The customer app asks the image proxy for display-sized WebP (`w=240&q=72&f=webp` for a card). Measured on 2026-12-28 against production with 5 store banners:

| | Before (production today) | After PR #393 |
|---|---|---|
| Original download | 55 KB, 164 KB, 252 KB, 293 KB (JPEG), 1.9 MB (PNG); 0.7–11 s on the test connection | unchanged (originals are not used by cards) |
| Sized request, first time | falls back to the **full original** | unchanged on a cold miss (the resize is cached for next time) |
| Sized request, derivative exists | **HTTP 400** (unsigned URL on R2's private endpoint): the image does not load | signed redirect → WebP derivative (expected a few KB to tens of KB) |
| Cache-Control on the derivative redirect | `public, max-age=604800, immutable` (on a broken target) | `private, max-age=300` for signed targets; 7-day immutable only for a real public domain |

**Status:** before = measured (prod, read-only); after = **NOT VERIFIED** until #393 is deployed. Re-measure with the scratchpad script `prod-image-bytes.mjs`.

**Device metrics** (time to first visible store image, cache-hit ratio, decode time, frame drops): **NOT VERIFIED**. They need a build and a physical device with a profiler (Android Studio / Perfetto). None were collected.

Already in the app before this work (code read): `expo-image` with disk cache; sized URLs snapped to a width ladder (64…1080) with DPR capped at 2 and lowered on 2G/3G; FlashList on the store lists.

## 2. Client polling (customer app, PR #392)

| Screen | Before | After | Basis |
|---|---|---|---|
| Finished ride, fare open | 1 request / 3 s while the screen is open, with no end: 1,200 per hour, indefinitely | 3 s for 3 min, 10 s until 10 min, 30 s until 30 min, then stop: **142 requests in the first 30 min, then 0** until the customer returns, resumes or taps "Check payment status". First hour: 142 vs 1,200 (−88 %) | derived from code |
| Support ticket chat, realtime subscribed | every 4 s = 900 per hour | every 30 s = **120 per hour** (−87 %); 4 s whenever realtime is not subscribed | derived from code |
| Checkout, covered by another screen | ruleset version every 60 s | **0** while covered; one re-check on return | derived from code |
| Notification detail opened from the list | 1 inbox request (100 items) per open | **0** when the list page is < 60 s old and has the item (memory only, owner-stamped) | derived from code |
| Payment confirming, network down | retry every 1.5 s forever | backoff 1.5 → 3 → 6 → 10 s (still unlimited, because the payment may be captured) | derived from code |
| Back online after a drop | no refetch (React Query never learned about connectivity) | stale on-screen queries refetch once | derived from code |

Device confirmation of all six: **NOT VERIFIED**.

## 3. Database and realtime (production, read-only)

| Item | Finding | Status |
|---|---|---|
| Share of statement time | 86–89 % is Supabase Realtime change polling (~10 ms per poll, 3,100–4,700 polls/hour), from `pg_stat_statements` deltas over two one-hour windows on 2026-12-27 | measured (prod, read-only) |
| Which published tables change | 17 tables are in the realtime publication. **98.5 %** of their cumulative writes are updates to the two store tables (`merchant_stores`, `merchant_store_availability`, about 135,600 updates each on about 20 rows): the store schedule engine rewriting rows every tick | measured (prod, read-only) |
| Current write rate on those tables | about 119 updates/hour each, over a 90-second window on 2026-12-28 | measured (prod, read-only) |
| Lever in code | `STORE_SCHEDULE_CONDITIONAL_WRITES` (shipped in #380, default off) writes only real changes. It waits on owner question Q-SS-2 | owner decision |
| Lever in the project | removing high-churn tables from the publication, or changing Realtime's polling, is a Supabase project-level change. It needs an impact assessment and approval, and was **not** done | PENDING APPROVAL |

At today's traffic most of the polling cost is Realtime's own cadence, not our write volume. Turning on conditional writes removes the per-tick rewrites but will not by itself remove most of the polling time.

## 4. Redis (production, read-only, 2026-12-27/28)
11 clients, 11.7 MB used, ~3,435 keys, 0 rejected connections, ~3–17 operations/second. No OTP-limiter keys were present on 2026-12-28, consistent with no OTP sends in the previous 24 h. Nothing here justifies a larger plan; **no purchase recommended or made**.
