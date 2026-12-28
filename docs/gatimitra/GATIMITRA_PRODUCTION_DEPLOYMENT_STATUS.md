# GatiMitra — Production Deployment Status

Snapshot: 2026-12-28 ~18:30 UTC. Main = `68b0364b`.

Sources:
- GitHub Actions runs (the run id is given for each item);
- public health endpoints (GET only);
- read-only SQL in `READ ONLY` transactions.

## Merges (owner-approved sequence, 2026-12-28)

| Order | PR | Merged (UTC) | Merge commit | Required checks on main | Deployment |
|---|---|---|---|---|---|
| 1 | #393 resized-image redirects | 16:46 | `709a45dc` | `ci` 52340273884 success | backend-deploy 52340274008 **success** (16:54) |
| 2 | #391 Android native-only Razorpay | 16:57 | `0b2bd299` | `ci` 52342227478 success | none: customer app only; reaches users only through an app build |
| 3 | #392 D-1…D-7 + bounded fare poll | 17:08 | `329b4272` | `ci` 52344200746 was cancelled by the workflow's own concurrency rule when #390 landed. The next run on `68b0364b` contains #392 and passed | none: customer app only |
| 4 | #390 dashboard celebrations reconcile | 17:10 | `68b0364b` | `ci` 52344491167 success; `pg-integration` 52344491010 success | backend-deploy 52344491191 **success** (17:14); dashboard-deploy 52344491218 **success** (17:25). **No migration was run** |
| 5 | #394 (these reports) | — | — | — | docs only |

No merge produced a regression or a migration conflict.

## Health after each deployment

| Check | After #393 (16:57) | After #390 (17:34) |
|---|---|---|
| API `/v1/health` | 200, database connected, uptime 163 s (new container) | 200, database connected, uptime 1,231 s (the container deployed at 17:14) |
| ws `/healthz` | `{"ok":true,"redis":true}` | same |
| Customer website | 200 | 200 |
| Control / partner / treasury | 307 / 307 / 303 to login | same |
| Rider web | 200 | 200 |
| Celebrations APIs without a session | — | 401 `SESSION_REQUIRED` on all four, including POST |
| Celebrations schema in production (read-only comparison, before and after) | — | unchanged; matches the reconciled migration files |

## Current state per component

| Component | Deployed commit | Pending |
|---|---|---|
| Backend API | `68b0364b` (backend-deploy, 17:14 UTC) | #395 (docs, ops scripts and a migration only: no runtime change) |
| Workers (eta, notification, outbox-relay, payment, ws-gateway) | `c482e3fc` (workers-deploy, 2026-12-27); no worker code changed since | none. **financial-rule-worker not running** (kept stopped) |
| Dashboard (control) | `68b0364b` (dashboard-deploy, 17:25 UTC) | none |
| Partner site, customer website | `b9b41bd1` (2026-12-27) | none |
| Coredash (treasury) | `0456091e` (2026-12-01) | none |
| Rider web | `1d2e14f7` (2026-12-19) | none |
| Customer app (Android) | Internal preview build `9065bfe2` from `68b0364b` (finished, checked, not distributed). Play Store build unchanged | distribution needs separate approval |
| Rider app, merchant app | unchanged in this work | none |

## Customer preview APK (owner-approved: one internal build)

- EAS build `9065bfe2`, profile `preview` (internal distribution, APK), from main `68b0364b`. Started after #391 and #392 were merged and their checks passed.
- **Backend environment: production.** The profile sets the API to `https://api.gatimitra.com` and uses the production Supabase project. Any payment completed in this build would be a real payment, and **none is authorised**. Payment checks on it stop at opening the native Razorpay sheet and cancelling it; a cancelled sheet charges nothing. A test-mode payment needs a build pointed at a test backend.
- **Result:** FINISHED 2026-12-28 18:01 UTC; version 1.0.1 (18), the same version code as the previous preview build `d276a292`; APK 222,007,091 bytes; zip integrity OK.
- **APK checks** (downloaded to an isolated folder, then deleted):
  - native Razorpay bridge present in dex: `GmRazorpayModule`, `GmNativePackage`, `GmRazorpayCheckout`, Razorpay `Checkout` and `CheckoutActivity`;
  - the manifest declares `CheckoutActivity`;
  - the JS bundle contains #391's unsupported-build message and `payment_checkout` diagnostics, and #392's "Check payment status" button;
  - the bundle targets `api.gatimitra.com`;
  - secret scan: no secret values. The only embedded JWT is the public `anon` key. The one name match, `DATABASE_URL_RESOURCE_NAME`, is an SDK identifier in the dex string table, not a value. No database URL is present.
- Not published to any store, not distributed.

## Database migrations
- **No migration was run** by any merge or deploy: no workflow runs migrations.
- Celebration objects already existed in production. #390's files (backend 0672–0676, dashboard 0658–0662) match the production catalog exactly (checked read-only before and after the merge). **Do not run** them against production.
- Still **not applied**: backend 0661, 0662, 0663, 0666, 0667, 0670, 0671 (each needs approval), and 0677 (#395, needs approval).

## Production data and finance
- **No refund, payment, outbox change or other production write was made.** Every production query was read-only.
- The 52 undelivered outbox notices are unchanged: same set and id fingerprint, no disposition. **Suppression is not approved.** An evidence pack and dry run were prepared privately for the owner. The reversible, audited procedure is in #395, not applied.

## Image configuration (from #393)
- Production's public base for resized images points at R2's **private S3 API endpoint**, not a public bucket domain. #393 detects this and signs the redirect, so images load (measured: 302 → 200 `image/webp`).
- A real public image domain (R2 custom domain or `r2.dev`) would allow 7-day immutable CDN caching. That is an infrastructure change for the owner; nothing was changed.

## Rollback references
- Backend: redeploy `c482e3fc` (before #393), or `709a45dc` (before #390).
- Dashboard: redeploy `b9b41bd1` (before #390).
- Customer app: no production rollout happened.
