# Financial correctness release — proposal (release group A)

Status: **proposal only.** Nothing here is merged or deployed. Merging into `main`, deploying, and applying migration
0663 in production each need the owner's approval. Both pull requests are independent of the Redis chain
(#373 → #375 → #376) and of each other, so they can ship first and on their own.

## 1. Contents

| Item | Pull request | What changes | Evidence | Production today |
|---|---|---|---|---|
| One renewal charge per due period (F-21) | #377 | each renewal charge carries a period reference; re-runs, retries and concurrent runs post at most one charge per period | old code double-charged in 3/3 concurrent runs; fixed code one charge per period with and without 0663 | a concurrent or retried renewal can charge twice |
| Subscription postings under the wallet row lock (F-32) | #377 | debits and ledger-only records lock the rider's wallet row and re-check the reference under the lock (the settlement engine's pattern) | old code lost concurrent credits (₹23 / ₹57 off); harness: ledger = balance every round | a credit landing at the same moment can be overwritten |
| Deadlock victims retried | #377 | 40P01 / 40001 retried up to twice; each attempt re-checks the reference, so a retry never posts twice | 3–6 victims per run, all posted once | — |
| A saved charge is never reported as failed (A-05) | #377 (`5471a352`, cherry-pick of `71fb97ff`) | after the posting commits, the penalty-streak and dispatch-block steps log a warning instead of throwing; the dispatch block is derived again by the periodic restriction check | real PostgreSQL: a trigger makes every riders update fail; charge reported once, recorded once, retry charges nothing; the old module fails the test (on #377 and on #376) | a failure in those steps reports a charge that was made as failed: the wallet purchase creates no subscription and a retry charges again; the first-accept fee leaves the paid period unextended |
| Database backstop for F-21 (migration 0663, optional) | #377 | partial unique index on `(rider_id, ref)` for period references | apply → rollback → re-apply in CI; production preflight: 0 duplicate groups, 36 old-format rows (not covered) | not applied |
| Payment reconciler writes only unchanged checkouts | #374 | every pending-checkout update is conditional on the row being unfinalised and in the state the sweep read; skipped writes are logged | 7/7 on production table definitions; previous code fails 5/7 | a sweep can overwrite a checkout that changed after it was read |
| Timed out-of-stock expiry reaches cached menus (F-18) | #374 | the menu version moves when a timed out-of-stock ends; the delta returns every row that moved it; the dashboard add-on link sync stamps `updated_at` | 6/6; previous code fails 4/6 | a customer with a cached menu keeps seeing the item out of stock |

The wallet files on #377 are byte-identical to those on #376, so landing the Redis chain later does not conflict.

### Branch ancestry and patch equivalence (verified 2026-12-25, `git merge-base` / `git cherry`)

All six branches start at `main` = `1d2e14f7` (none is behind `main`).

| PR | Branch head | Contained in #376 (`feat/redis-wave2`)? |
|---|---|---|
| #373 | `73f1abf0` | yes, ancestor |
| #375 | `815a9678` | yes, ancestor (it is #376's base branch) |
| #374 | `233f35ea` | yes, ancestor |
| #378 | `35cc4aff` | yes, ancestor |
| #377 | `5471a352` | not an ancestor. 3 of its 6 commits are patch-identical in #376 (`6eb802db`, `a9b631b1`, `5471a352`). The other 3 (`f2984ca9`, `02135d6d`, `59c816e0`: CI workflow, fixture builder, 0663 apply script) differ only because #376 extended the same files later. Production code is byte-identical: `rider-subscription-wallet.ts`, `rider-subscription.service.ts`, 0663 and its rollback, `apply-sql-file.mjs` |

Consequences: merging #374 or #378 into `main` first adds nothing #376 does not already carry (same commits). Merging
#377 first and #376 later conflicts only in CI and test-support files (`pg-integration.yml`, `build-pg-fixture.mjs`,
`rider-wallet-concurrency.pg.test.ts`, `pending-migrations.txt`, `tables.txt`, the frozen `schema.sql`); #376's
version is the newer one in every one of them (it only adds, apart from reworded comments and the pg_dump
`\restrict` line it dropped from `schema.sql`): take it when resolving. No production code conflicts.

## 2. Release order

1. **#377** (backend only). Merge → the backend deploy workflow (`backend.yml`) runs on the push to `main`.
2. **Migration 0663** (optional, any time after step 1): preflight, apply, verify with the commands in
   `REDIS_MIGRATION_VERIFICATION.md` (runbook section). The code is correct without it.
3. **#374** (backend + one dashboard route). Merge → `backend.yml` and `dashboard.yml` deploy.

Steps 1 and 3 can be swapped; there is no dependency between them.

## 3. Verification after each step (read-only)

- Backend health endpoint green; no new error class in the backend log for 30 minutes.
- After #377: new renewal charges carry `rider_sub_renew:<subscription>:due:<epoch ms>` references; no rider has two
  charges with the same reference; ledger sum equals wallet balance for riders charged since the deploy.
- Warnings `[subscription_fee] charge saved; a follow-up step failed` are expected to be rare; each one names the
  rider, reference and step. The periodic restriction check re-derives the dispatch block.
- After #374: `RECONCILER_WRITE_SKIPPED_ROW_CHANGED` appears only when a checkout changed during a sweep; a timed
  out-of-stock item returns to customers' cached menus when its time ends.

## 4. Rollback

| Step | Rollback | Data effect |
|---|---|---|
| #377 | previous backend image (`:sha` tag) | none; references already written stay valid |
| 0663 | `0663_rider_subscription_renewal_ref_unique_rollback.sql` (drops the index only) | none |
| #374 | previous backend and dashboard images | none |

A `23505` on the 0663 index means a duplicate charge was refused; investigate before rolling it back.

## 5. Risks

- Lock waits on a busy wallet row: measured p95 0.7–1.3 s at 16–96 concurrent operations on one wallet (local VM).
- A follow-up step that fails after a charge is no longer retried inline; the dispatch block can lag until the next
  periodic restriction check.
- Rare local test failures (about 1 in 100 runs) traced to the Docker VM being starved of CPU; every one rolled back
  cleanly. CI ran the harness 30/30 (192 executions) with invariants intact (U-24).

## 6. Approvals needed

1. Merge #377 into `main` and deploy the backend.
2. Apply migration 0663 in production (optional backstop).
3. Merge #374 into `main` and deploy the backend and dashboard.
