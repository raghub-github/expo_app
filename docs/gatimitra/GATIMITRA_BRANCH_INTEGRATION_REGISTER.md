# GatiMitra — Branch Integration Register

Snapshot: 2026-12-28, `origin/main` = `ed5efe26`. Method: for every remote branch, `git rev-list --left-right --cherry-mark origin/main...branch` (commits ahead, of which have **no patch-equivalent in main**, and commits behind), plus PR state from GitHub. No branch was deleted, rebased or force-pushed.

Classes: **Already merged** · **Ready to merge** · **Needs rebase and fixes** · **Superseded by main** · **Intentionally abandoned** · **Waiting for an owner decision**.

## Summary

| Class | Branches |
|---|---|
| Already merged (0 commits ahead) | 275 of the 292 pre-existing remote branches |
| Superseded by main (ahead only by patch-equivalent commits, or by a squash-merged PR) | 13 |
| Ready to merge (open PR, CI green, reviewed) | 4 new PRs: #390, #391, #392, #393 (see below); #393 CI still running at the time of writing |
| Needs rebase and fixes | 0 (the one that needed it, `feat/dashboard-celebrations-analytics-ui`, was reconciled into #390) |
| Intentionally abandoned (diagnostic scripts, never meant for main) | 3 |
| Waiting for an owner decision | merge approval for #390–#393 |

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
| #390 | `feat/dashboard-celebrations-reconcile` | dashboard celebrations + hourly analytics export, reconciled | CI 9/9 green; **merge needs approval** |
| #391 | `fix/customer-razorpay-native-only` | Android customer payments only through the native Razorpay SDK; checkout diagnostics | CI green; needs a customer build + device check after merge |
| #392 | `fix/customer-defects-d1-d7` | bounded finished-ride fare checks + D-1…D-7 | CI green; needs a customer build + device check |
| #393 | `fix/image-derivative-redirect` | resized store/menu images: signed redirects, correct cache lifetime | backend; CI running at the time of writing |
| (this) | `docs/gatimitra-master-2026-12-28` | the GATIMITRA_* reports | docs only |

No open PR existed before #390. Recommended merge order: #393 (backend, independent) → #391 → #392 (both customer app; no file overlap) → #390 (dashboard) → this docs PR. One customer build after #391 and #392 are both in main.
