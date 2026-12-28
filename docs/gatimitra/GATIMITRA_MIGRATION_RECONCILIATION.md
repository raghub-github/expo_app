# Migration reconciliation (2026-12-28)

Scope: `backend/drizzle/` and `dashboard/drizzle/`, including the migrations on
`feat/dashboard-celebrations-analytics-ui`. Production was checked with read-only
catalog queries (object presence only, no data). The detailed output stays in the
private audit, outside this repository.

## How migrations are tracked

- `backend/drizzle/` and `dashboard/drizzle/` are independent numbered folders. Both
  apply to the same database. Several changes exist in both folders under different
  numbers (for example `backend/0660_merchant_dashboard_accept_reject_io_safe` and
  `dashboard/0657_merchant_dashboard_accept_reject_io_safe`). Every migration is written
  to be idempotent, so applying both copies is safe.
- `public.schema_migrations` is not a complete record. Its newest row is
  `0657_merchant_dashboard_accept_reject_io_safe` (2026-12-12). Migrations applied later
  by hand (0656, 0657, 0664, 0665 and the celebration tables below) are not in it.
  Whether a migration is applied is therefore decided by checking its objects in the
  catalog, never by the ledger alone.

## Dashboard celebrations branch

The branch adds five backend migrations numbered 0660–0664 and five dashboard
migrations numbered 0658–0662, all for the celebration banner tables.

| Branch file | Problem | Decision | File on main after integration |
|---|---|---|---|
| backend `0660_celebration_banners` (+ rollback) | 0660 is taken on main (`0660_merchant_dashboard_accept_reject_io_safe`) | renumbered, content unchanged except comments | `0672_celebration_banners` (+ rollback) |
| backend `0661_celebration_banner_colors` | 0661 is taken (`0661_cache_versions_commission`, pending) | renumbered | `0673_celebration_banner_colors` |
| backend `0662_celebration_schedule_crackers` | 0662 is taken (`0662_store_menu_versions`, pending) | renumbered | `0674_celebration_schedule_crackers` |
| backend `0663_celebration_system_user_targets` | 0663 is taken (`0663_rider_subscription_renewal_ref_unique`, pending) | renumbered | `0675_celebration_system_user_targets` |
| backend `0664_celebration_schedule_window` (+ rollback) | 0664 is taken (`0664_event_outbox_disposition`, applied in production) | renumbered | `0676_celebration_schedule_window` (+ rollback) |
| dashboard `0658`–`0662` | no clash inside `dashboard/drizzle/` (its newest on main is 0657) | kept | unchanged |

Why renumbering is safe here:

- Production already has both celebration tables, created on 2026-12-24 by the
  branch's own scripts (`dashboard/scripts/run-0658-…`, `run-0661-…`, `run-0662-…`)
  outside the migration runner. A read-only check found that they match the final state
  these migrations produce, including the system-user targets, the schedule window check
  and the colour and crackers columns. There is 1 banner and 1 target row.
- No ledger row exists under the backend numbers 0660–0664 for these files, so no
  recorded migration identity changes.
- Every statement is guarded (`IF NOT EXISTS`, catalog checks in `DO` blocks), so
  running the renumbered files again against production would change nothing. They are
  **not** to be run there: production already has the result.
- 0675 (system-user targets) contains a branch for an older layout where targets pointed
  at customers. That layout never existed outside the developer's databases. It deletes
  target rows only when a `customer_id` column is present, which production does not have.

The three `run-*` scripts and `check-celebration-columns.ts` were removed. They applied
SQL directly to whatever `DATABASE_URL` was configured, and their work is done. The
repository's general script (`backend/scripts/db/apply-sql-file.mjs`) remains the way to
apply a migration.

The celebration tables are not added to the CI schema (`backend/test-support/pg-ci/`).
They reference `system_users`, which the frozen CI baseline does not contain, and no CI
test reads them. Their API behaviour is tested with module mocks
(`dashboard/src/lib/celebrations/celebration-api.test.mts`).

## Pending migrations on main

Production was checked for each migration's key objects (tables, functions, triggers,
indexes):

| Migration | Production | Effect of applying it |
|---|---|---|
| 0661 `cache_versions_commission` | **not applied** (no table, function or triggers) | commission writes bump a version; cached commission display refreshes at once |
| 0662 `store_menu_versions` | **not applied** | menu snapshot follows deletes and moves at once instead of after its 60 s lifetime |
| 0663 `rider_subscription_renewal_ref_unique` | **not applied** (no index) | database backstop against a second renewal charge; the code is already safe without it |
| 0664 `event_outbox_disposition` | applied 2026-12-22 (column present) | — |
| 0665 `search_functions_missing_columns` | applied 2026-12-22 | — |
| 0666 `store_menu_config_versions` | **not applied** | item options snapshot can be shared |
| 0667 `offer_config_versions` | **not applied** | featured offers can be shared once its `enabled` row is set |
| 0670 `billing_config_cache_versions` | **not applied** (no triggers) | billing configuration snapshot becomes active |
| 0671 `otp_send_ledger` | **not applied** (no table) | database OTP ledger, used only with `OTP_GUARD_DB_LEDGER=on` |
| 0672–0676 celebrations | already in production (see above) | none; do not run |

Each pending migration is additive and idempotent, sets lock and statement timeouts,
and has a rollback file. The deployed code detects each missing object and keeps the
previous behaviour. Applying any of them in production needs owner approval, a
before-and-after catalog check, and the order in `docs/redis-integration/REDIS_FINAL_REPORT.md` §11.

The numbers 0668 and 0669 are unused in `backend/drizzle/`. The next free backend number
after this integration was 0677; #395 then used it (applied in production 2026-12-28, owner-
approved), so the next free number is 0678.
