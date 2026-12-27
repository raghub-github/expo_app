# Migrations 0661 / 0662 / 0663 — verification and runbook

Status (2026-12-21):
- Verified on local copies of the production schema; **not applied to production.**
- Applying them needs separate approval. The commands below were prepared, not run.

## 1. How this was verified

| Evidence | Where |
|---|---|
| Production-equivalent schema | the schema-only production dump (PG 17.6, 760 tables) loaded into a local PostgreSQL 17 container, with no 0661–0663 objects |
| Synthetic volumes | 2,000 stores, 20,000 categories, 200,000 items, 100,000 images, 10,000 commission rules, 20,000 riders, 1,000,000 ledger rows (including old- and new-format renewal refs). Production today holds far less (§2) |
| Lock modes | each migration applied inside a transaction and inspected in `pg_locks` before rollback, both on a clean schema and over existing objects |
| Blocking | three pre-opened sessions: a writer holding a row lock for 3 s and for 7 s, the migration, and a new reader and new writer started 400 ms later |
| Trigger overhead | `EXPLAIN ANALYZE` in rolled-back transactions, new triggers off vs on, 5 interleaved rounds, medians |
| Apply / rollback / re-apply / idempotent re-apply | GitHub Actions on PostgreSQL 17.6 (`pg-integration` workflow), plus locally |
| Behaviour | `commission.versioning.pg.test.ts`, `menu.versioning.pg.test.ts` and `rider-subscription.renewal.pg.test.ts` run before and after the migrations in CI |
| Production facts | read-only catalog and count queries (no row data), 2026-12-21 |

Local timings come from Docker Desktop on Windows, which is slower and noisier than the production database. Use the
ratios, not the absolute numbers.

## 2. Production facts (read-only, 2026-12-21)

| Item | Value |
|---|---|
| Server | PostgreSQL 17.6 |
| `merchant_menu_items` / `_categories` / `_item_images` | 606 / 205 / 241 rows |
| `merchant_store_commission_rules` | 1 row; `merchant_subscriptions` ~9; `merchant_plans` 3 |
| `wallet_ledger` (4 hash partitions) | 152 rows |
| 0663 preflight: duplicate (rider, new-format renewal ref) | **0 groups**; 0 new-format refs; 36 old-format renewal rows (not covered by the index) |
| Objects from 0661–0663 present | none |
| Triggers on `merchant_menu_items` | `merchant_menu_items_refresh_customer_visible` only |
| Sessions at the time | 12 client backends, 0 idle in transaction, 0 transactions older than 5 s |

## 3. Per migration

### 0661 — `cache_versions` + commission triggers

- **Purpose.** A per-scope counter that statement-level triggers bump on every change to commission inputs, from any
  app. Backend caches use it to verify cached commission values: the money path checks it before trusting a cached
  value.
- **Objects.**
  - Table `cache_versions` (RLS on, no grants).
  - `bump_cache_version()` (SECURITY DEFINER, fixed `search_path`).
  - Six `AFTER … FOR EACH STATEMENT` triggers on `merchant_store_commission_rules`, `merchant_subscriptions` (×2),
    `merchant_plans` (×2) and `store_onboarding_commission_config`.
- **Locks.**
  - First apply: `ShareRowExclusiveLock` on the four tables. This blocks their writes, not their reads.
  - Re-apply over existing triggers: `AccessExclusiveLock` (from `DROP TRIGGER`), which blocks reads too.
- **Measured.**
  - Apply: ~0.2 s, rollback ~0.06 s.
  - Trigger cost: one statement-level bump per statement, ~0.6 ms per statement (10,000-row update: no measurable
    difference within noise).
- **Old code with the migration applied:** no effect; triggers only bump a counter.
- **New code without the migration:**
  - The money path reads commission straight from the database (correct, uncached).
  - Display values are cached for up to 30 s (L1), or 5 min if the Redis L2 were enabled.
  - **0661 must therefore be applied before `REDIS_CACHE_ENABLED=true`.**

### 0662 — `store_menu_versions` + menu triggers

- **Purpose.** A reliable menu version (ETag, `/menu/version`, `/menu/delta`, menu snapshot cache):
  - `updated_at` is maintained on real changes even when a writer forgets to set it;
  - deletes and moves record a strictly increasing per-store `changed_at`, so the version can never go backwards.
- **Objects.**
  - Table `store_menu_versions`.
  - Functions `gm_store_menu_changed`, `gm_menu_rows_deleted` and `gm_menu_row_moved` (SECURITY DEFINER), plus
    `gm_menu_touch_updated_at`.
  - Nine triggers on items, categories and images:
    - `BEFORE UPDATE` row-level touch;
    - `AFTER DELETE` statement-level, with transition tables;
    - `AFTER UPDATE OF store_id / menu_item_id` row-level, firing only on a real move.
- **Locks.**
  - First apply: `ShareRowExclusiveLock` on the three menu tables.
  - Re-apply: `AccessExclusiveLock` (blocks menu reads for the duration).
- **Measured.**
  - Apply: ~0.3 s.
  - Trigger cost, median of 5 rounds:

| Operation | Without new triggers | With new triggers | New trigger time |
|---|---|---|---|
| Update 1,000 items, writer does not set `updated_at` | 1,175 ms | 1,324 ms | 36 ms |
| Update 1,000 items, writer sets `updated_at` | 1,340 ms | 1,284 ms | 10 ms |
| Update 1 item | 5.2 ms | 5.5 ms | 0.6 ms |
| Update 1,000 categories | 92 ms | 114 ms | 23 ms |
| Delete 10,000 images (statement trigger) | 87 ms | 339 ms | 238 ms |
| Delete one store's 100 items | 259 ms | 295 ms | 2 ms |

  The first version compared `to_jsonb()` copies of the 79-column item row, at 364 ms per 1,000 items. It now
  compares the rows' text form, which is about 10× cheaper and works for every column type. The versioning test
  covers NULL vs `''`, `jsonb` and array edits, and equal-value rewrites, and it fails against a weaker check.

  The existing `merchant_menu_items_refresh_customer_visible` trigger costs ~0.6 ms per updated row by itself. The new
  touch trigger adds about 6% to that.
- **Old code with the migration applied:**
  - Writers that set `updated_at` keep their value.
  - Writers that don't now get `now()`, which is the intended fix.
  - Deletes record a store change.
  - No writer path changes otherwise; no order path writes these tables.
- **New code without the migration:** the version falls back to `updated_at` only, which was the previous behaviour.
  This is covered by a test.

### 0663 — unique renewal-ref index on `wallet_ledger`

- **Purpose.** Database-level guarantee of one renewal charge per rider per billing period. It is defence in depth:
  the application already serialises postings under a row lock (PR #377).
- **Object.**

  ```sql
  CREATE UNIQUE INDEX wallet_ledger_rider_sub_renew_ref_uidx ON wallet_ledger (rider_id, ref)
  WHERE ref ~ '^rider_sub_renew:[0-9]+:due:[0-9]+$'
  ```

  It is not `CONCURRENTLY`, because PostgreSQL cannot build a partitioned index concurrently.
- **Locks.** `ShareLock` on the parent and all four partitions while building. This blocks ledger writes, not reads.
- **Measured.**
  - 1,000,000 rows: 1.7 s.
  - Production's 152 rows: milliseconds.
- **Old code:** writes old-format refs, which the index does not cover, so there is no effect.
- **New code without the index:** correct; the locked duplicate check still applies.
- **Failure mode:** fails with 23505 only if duplicates exist. The production preflight shows none.

## 4. What an open transaction does to the migration (measured)

A writer holding a row lock on the hot table, with the migration starting at t = 0 and a new reader and new writer at
t = 400 ms:

| Migration | Writer holds 3 s | Writer holds 7 s (> `lock_timeout` 5 s) |
|---|---|---|
| 0661 | migration waits, then completes at 3.05 s. New writer waits 2.9 s. New reader 13 ms | migration fails `55P03` at 5.1 s; nothing applied. New writer waits 4.6 s. Reader 10 ms |
| 0662 | completes at 3.1 s. New writer 2.7 s. Reader 13 ms | `55P03` at 5.1 s. New writer 4.7 s. Reader 10 ms |
| 0663 (1M rows) | completes at 5.5 s (wait plus build). New writer 5.0 s. Reader 92 ms | `55P03` at 5.0 s (new writer waited on the holder's own wallet row) |

So:
- **Readers are never blocked by a first apply.**
- New writes to the affected tables can queue behind a waiting migration, for at most `lock_timeout` (5 s).
- If the migration cannot get its lock in time, it fails cleanly with `55P03`. Safe to retry.
- **A re-apply takes `AccessExclusiveLock` on 0661 and 0662's tables**, which blocks reads as well. Only re-run in a
  quiet window.

## 5. Order and compatibility

All three are expand-only, and each is compatible with both old and new code (§3). Recommended order:

1. **0663** — independent of the Redis work; it can ship with the urgent wallet release (#377) or any time after it.
2. **0661**, then **0662**, before the backend from #375/#376 is deployed. The new code then has versioning from its
   first start. If the backend goes first, it is still correct: commission falls back to direct reads, and the menu
   version to `updated_at`.
3. Only after 0661 is live: consider `REDIS_CACHE_ENABLED=true` (release group G).

Each migration file must run as **one transaction**:
- A failure then leaves nothing half-applied.
- The file's `SET lock_timeout` / `statement_timeout` reach its DDL. The production connection goes through
  Supabase's transaction-mode pooler (port 6543), where separate statements can land on different server connections.
- Each file ends with `RESET lock_timeout; RESET statement_timeout;` so a pooled server connection does not keep
  them, as 0654 already does.

`backend/scripts/db/apply-sql-file.mjs` sends the whole file as one simple-protocol query, which PostgreSQL runs as
a single implicit transaction. The files are idempotent, so a re-run is safe; note the stronger locks a re-run takes
(§4).

## 6. Runbook (prepared, not executed)

Run from `backend/` on the machine that holds `.env.prod-access.local`. `psql` is not required. Neither script
prints the connection string.

**Preflight** (read-only; expect every `*_expect_0` to be 0 and nothing present yet):

```bash
node scripts/db/check-0661-0663.mjs --env-file .env.prod-access.local
```

**Apply**, one at a time and in this order. If a run fails with `55P03` (lock not obtained in 5 s), nothing was
applied: wait and re-run the same command.

```bash
node scripts/db/apply-sql-file.mjs --env-file .env.prod-access.local --yes --file drizzle/0663_rider_subscription_renewal_ref_unique.sql
node scripts/db/apply-sql-file.mjs --env-file .env.prod-access.local --yes --file drizzle/0661_cache_versions_commission.sql
node scripts/db/apply-sql-file.mjs --env-file .env.prod-access.local --yes --file drizzle/0662_store_menu_versions.sql
```

**Verify** (read-only):

```bash
node scripts/db/check-0661-0663.mjs --env-file .env.prod-access.local
```

Expect:
- all three objects present, with `0661_triggers_expect_6` = 6 and `0662_triggers_expect_9` = 9;
- `cacheVersions` lists `commission=1`;
- every `dataApiGrants_expect_false` is `false`.

Then check one merchant menu price edit, one customer menu load, and the backend logs for `cache_versions` or
`store_menu_versions` errors.

**Recovery.** Each rollback file is idempotent. Apply it with the same script (`--file drizzle/<name>_rollback.sql`):

| Situation | Action |
|---|---|
| A migration failed with `55P03` | nothing was applied; re-run later |
| Writes to menu or commission tables fail after 0661/0662 | `…/0662_store_menu_versions_rollback.sql` and/or `…/0661_cache_versions_commission_rollback.sql`. The backend falls back automatically (§3) |
| A renewal posting fails with `23505` on the new index | that is the index doing its job (a duplicate charge was refused). Investigate before any rollback; `…/0663_…_rollback.sql` only drops the index |

Rollback drops the version tables. The counters restart when the migration is re-applied; the code compares them for
equality only, so a reset just causes one cache refresh.
