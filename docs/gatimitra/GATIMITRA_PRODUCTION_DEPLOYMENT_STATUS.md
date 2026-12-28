# GatiMitra — Production Deployment Status

Snapshot: 2026-12-28 ~16:30 UTC. Main = `ed5efe26`. The commits after `c482e3fc` are documentation only. Sources:
- GitHub Actions deploy runs (latest successful run per workflow);
- public health endpoints (GET only).

No deploy was started in this session.

| Component | Deployed commit (workflow run) | Health 2026-12-28 | Pending changes for it |
|---|---|---|---|
| Backend API | `c482e3fc` (backend-deploy, 2026-12-27 17:47 UTC) | `/v1/health` 200, database connected | #393 (image redirects), PENDING APPROVAL |
| Workers (eta, notification, outbox-relay, payment, ws-gateway) | `c482e3fc` (workers-deploy, 2026-12-27 17:47 UTC) | ws `/healthz` `{"ok":true,"redis":true}` | none. **financial-rule-worker not running** (kept stopped) |
| Dashboard (control) | `b9b41bd1` (dashboard-deploy, 2026-12-27 17:20 UTC) | 307 → login | #390 celebrations, PENDING APPROVAL |
| Partner site | `b9b41bd1` (2026-12-27 17:20 UTC) | 307 → login | none |
| Customer website | `b9b41bd1` (cxsite-deploy, 2026-12-27 17:20 UTC) | 200 | none |
| Coredash (treasury) | `0456091e` (2026-12-01) | 303 → login | none |
| Rider web | `1d2e14f7` (2026-12-19) | 200 | none |
| Customer app (Android) | Preview build `d276a292` from `45c3d2d3` (2026-12-27, internal, not distributed). Play Store build unchanged | — | #391 + #392 → **new EAS build after merge**; no distribution without approval |
| Rider app | unchanged in this work | — | none (the "lost accept to cancellation" message waits on owner question Q-W11-2) |
| Merchant app | unchanged in this work | — | none |

## Database migrations
See `GATIMITRA_MIGRATION_RECONCILIATION.md` (in PR #390).
- Still **not applied**: backend 0661, 0662, 0663, 0666, 0667, 0670, 0671 (each needs approval).
- Celebration objects already exist in production; PR #390 renumbers their backend files to 0672–0676. **Do not run** those files against production.
- This session applied **no** migration.

## Production data and finance
- **No refund, payment, outbox change or other production write was made.** Every production query was read-only.
- Order 26 (₹314.34, refund failed 2026-08-26): the payment was a **Razorpay test-mode** payment, made with Razorpay's test UPI handle. No customer money is involved. Details are in the private findings.
- The 52 undelivered outbox notices are unchanged (same set, no disposition). The reason they were held (order 26) is resolved; suppressing them still needs approval.

## Rollback references
- Backend and workers: redeploy `b9b41bd1` / `a1f25777` (as recorded in `REDIS_FINAL_REPORT.md`).
- After #393: redeploy `c482e3fc`.
- Dashboard after #390: redeploy `b9b41bd1`.
