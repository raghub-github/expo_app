# GatiMitra — Branch Integration Register

Snapshot: 2026-12-28, `origin/main` = `ed5efe26`. Method: for every remote branch, `git rev-list --left-right --cherry-mark origin/main...branch` (commits ahead, of which have **no patch-equivalent in main**, and commits behind), plus PR state from GitHub. No branch was deleted, rebased or force-pushed.

Classes: **Already merged** · **Ready to merge** · **Needs rebase and fixes** · **Superseded by main** · **Intentionally abandoned** · **Waiting for an owner decision**.

## Summary

| Class | Branches |
|---|---|
| Already merged (0 commits ahead) | 275 of the 292 pre-existing remote branches |
| Superseded by main (ahead only by patch-equivalent commits, or by a squash-merged PR) | 13 |
| Ready to merge (open PR, CI green, reviewed) | none left: #390–#393 were merged on 2026-12-28 in the owner-approved order (see below) |
| Needs rebase and fixes | 0 (the one that needed it, `feat/dashboard-celebrations-analytics-ui`, was reconciled into #390) |
| Intentionally abandoned (diagnostic scripts, never meant for main) | 3 |
| Waiting for an owner decision | none: #395 was merged on 2026-12-28 with the owner's approval |

## Branches with work not in main

| Branch | Ahead (non-equivalent) / behind | Last commit | Class | Notes |
|---|---|---|---|---|
| `feat/dashboard-celebrations-analytics-ui` | 1 (1) / 209 | 2026-12-24 | **Reconciled → #390** | Cherry-picked with author preserved onto a fresh branch (`feat/dashboard-celebrations-reconcile`). Fixed: backend migration numbers clashed with main (0660–0664 → 0672–0676; production already has the objects, see `GATIMITRA_MIGRATION_RECONCILIATION.md`), one-off scripts removed, error messages no longer echo database errors, date validation on edit, 6 new route tests. Dashboard tests 122/122; all CI green. The original branch is left untouched |
| `feat/independent-pre-post-pickup` | 4 (4) / 877 | 2026-08-13 | Superseded by main | PR #108 merged (squash), so the commits are not patch-equivalent but the work is in main |
| `diag/test-order-push` | 1 (1) / 451 | 2026-09-21 | Intentionally abandoned | one-off diagnostic script |
| `diag/push-config` | 1 (1) / 455 | 2026-09-21 | Intentionally abandoned | one-off diagnostic script |
| `diag/rider-payout-recheck` | 3 (3) / 463 | 2026-09-20 | Intentionally abandoned | read-only diagnostic scripts |

## Ahead only by patch-equivalent commits (superseded by main)

`c_app`, `feat/dynamic-incentive-rider-offer`, `feat/dynamic-pricing-engine`, `feat/geo-pre-pickup-compensation`, `feat/parcel-billing-rules`, `feat/pre-pickup-credit-on-cancel`, `feat/watchdog-auto-cancel`, `fix/merchant-easignore`, `fix/parent-area-manager-onconflict`, `fix/partner-google-oauth-redirect`, `fix/partner-oauth-invalid-flow-state`, `fix/pre-pickup-geo-all-services`: each has exactly one commit ahead whose patch is already in main.

## New branches from this work (2026-12-28)

| PR | Branch | Scope | State |
|---|---|---|---|
| #390 | `feat/dashboard-celebrations-reconcile` | dashboard celebrations + hourly analytics export, reconciled | **MERGED** `68b0364b` (2026-12-28 17:10 UTC); backend + dashboard deployed; no migration run |
| #391 | `fix/customer-razorpay-native-only` | Android customer payments only through the native Razorpay SDK; checkout diagnostics | **MERGED** `0b2bd299` (16:57 UTC); in preview build `9065bfe2`; device check NOT VERIFIED |
| #392 | `fix/customer-defects-d1-d7` | bounded finished-ride fare checks + D-1…D-7 | **MERGED** `329b4272` (17:08 UTC) after merging main in (test-list conflict with #391 resolved, 518/518); in preview build `9065bfe2`; device check NOT VERIFIED |
| #393 | `fix/image-derivative-redirect` | resized store/menu images: signed redirects, correct cache lifetime | **MERGED** `709a45dc` (16:46 UTC); **DEPLOYED** (backend-deploy success); measured after deploy |
| #394 | `docs/gatimitra-master-2026-12-28` | the GATIMITRA_* reports | **MERGED** `0942e8bd` (18:23 UTC); docs only |
| #395 | `feat/outbox-reversible-suppression` | audited, reversible outbox suppression (migration 0677, restore script, tests) | **MERGED** `f74fab5d` (23:30 UTC, owner-approved); main CI, pg-integration and backend-deploy green; then, each separately approved, migration 0677 applied in production (23:40 UTC) and the 52 notices suppressed (23:44 UTC); restore script not run |

No open PR existed before #390. Merge order used (owner-approved 2026-12-28): #393 → #391 → #392 → #390 → #394. One internal customer preview build was made after #391 and #392 were in main.
