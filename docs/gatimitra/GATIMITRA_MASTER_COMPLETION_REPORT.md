# GatiMitra — Master Completion Report (2026-12-28)

Status words:
- **IMPLEMENTED**: code written;
- **TESTED**: automated tests pass, with sabotage where noted;
- **MERGED**: in main;
- **DEPLOYED**: running in production;
- **DEVICE VERIFIED**: checked on a physical phone;
- **BLOCKED**;
- **PENDING APPROVAL**;
- **NOT VERIFIED**.

All production access in this pass was read-only: SQL in read-only transactions, Redis `INFO`/`SCAN`/`TTL`, and HTTP GET. Nothing was merged, deployed, migrated, refunded, suppressed or distributed.

## Results by phase

| # | Phase | Outcome | Status |
|---|---|---|---|
| 1 | Branch & migration reconciliation | 293 branches classified (`GATIMITRA_BRANCH_INTEGRATION_REGISTER.md`). The one branch with unmerged work was reconciled into #390. Migration report written (`GATIMITRA_MIGRATION_RECONCILIATION.md`, in #390) | TESTED; #390 PENDING APPROVAL |
| 2 | Android Razorpay | Release builds already contain the native SDK. Real payments are native; the WebView served only test payments. #391 removes the Android WebView fallback and adds diagnostics (`GATIMITRA_ANDROID_RAZORPAY_VERIFICATION.md`) | TESTED; PENDING APPROVAL; DEVICE NOT VERIFIED |
| 3 | Startup & home loading | Not changed in this pass. Earlier work (#368/#369/#371) is deployed. No new device measurements | NOT VERIFIED |
| 4 | Store images | **Production defect found and fixed:** resized images were redirected to an unsigned URL that R2 refuses (400), so cards showed either the multi-MB original or nothing. Fixed in #393 | TESTED; PENDING APPROVAL; after-deploy re-measure NOT VERIFIED |
| 5 | Navigation, rendering, API latency | Polling cut on four screens; reconnect refetch; duplicate store-page push fixed (#392) | TESTED; DEVICE NOT VERIFIED |
| 6 | Customer outstanding defects | D-1…D-7 and the finished-ride fare poll (#392) | TESTED; PENDING APPROVAL |
| 7 | Backend/DB/realtime | Realtime cost analysed per published table. The code lever (`STORE_SCHEDULE_CONDITIONAL_WRITES`) waits on Q-SS-2. A project-level change needs approval. Redis is well within its plan | Verified (read-only); no change made |
| 8 | Financial & operational blockers | Order 26: Razorpay **test-mode** payment, so no money owed. 52 outbox events reviewed one by one, set unchanged. OTP limiter deployed but no runtime evidence. financial-rule-worker still stopped | Verified (read-only); suppression PENDING APPROVAL; OTP NOT VERIFIED |
| 9 | Rider & merchant regression | No code changed in those apps. The rider "accept lost to cancellation" message waits on Q-W11-2 | NOT VERIFIED (device) |
| 10 | Dashboard & websites | #390 reviewed: celebrations behind super-admin auth, hourly export scoped by analytics access, parameterised queries, no raw HTML. All sites healthy | TESTED; browser check NOT VERIFIED |
| 11 | Benchmarks | Measured and derived numbers only (`GATIMITRA_PERFORMANCE_BEFORE_AFTER.md`). No load test, no capacity claim | partial |
| 12 | Merge | Four PRs ready (#390–#393) | PENDING APPROVAL |
| 13 | Deploy | None in this pass; current state in `GATIMITRA_PRODUCTION_DEPLOYMENT_STATUS.md` | — |
| 14 | Android builds & device tests | A new customer build is needed after #391 + #392 merge | NOT VERIFIED |

## Key findings
1. **Resized store images are broken in production.** Five store banners were measured. A sized request either downloads the original (55 KB to 1.9 MB) or gets HTTP 400 once the resized copy exists. Cause: the configured public base for resized images is R2's private API endpoint, so unsigned links are refused. #393 signs those links and stops caching the broken redirect for a week.
2. **Order 26's ₹314.34 was a test payment.** It was made with Razorpay's test UPI handle. So were all the other captured-but-unrefunded payments behind the 52 held notices. No customer is owed money. The refund had failed because no payment id was recorded in August. Today's refund code finds the id, or credits the wallet, and never calls Razorpay with an empty id.
3. **The WebView checkout was only ever used for test payments.** Every real customer payment went through the native Razorpay SDK. This corrects an earlier statement in #391.
4. **Realtime's database cost is mostly its own polling cadence.** The two store tables account for 98.5 % of published writes because the schedule engine rewrites rows every tick (~119/hour each now). Conditional writes would remove that, but the bigger saving needs a Supabase project decision.
5. **The finished-ride screen polled every 3 s indefinitely.** It now checks 142 times in the first 30 minutes, then stops, with a manual check button.

## Device checklist (after #391, #392 and #393 are merged and a customer build is made)
- **Payments** (`GATIMITRA_ANDROID_RAZORPAY_VERIFICATION.md`): native sheet for UPI, card and netbanking; cancel; kill and resume; forced failure gives a `payment_checkout` report.
- **Ride fare screen:** 3 s → 10 s → 30 s, then the "stopped checking" line and the button. The button restarts checking; leaving and returning restarts it too.
- **Pending payment:** cold start offline keeps the pending payment; a second account does not see it.
- **Ticket chat:** "Live" badge with 30 s polling; realtime off gives 4 s.
- **Notifications:** opening one from the list makes no inbox request; from a push it loads as before.
- **Reconnect:** airplane mode on, then off, refreshes the visible screen once; offline screens still show their error state.
- **Store links:** a restaurant link opens one store page (Back returns to where you were), both cold and warm.
- **Store images:** cards load small WebP images.
- **OTP:** two quick OTP requests on an owner phone: the second is refused with a cooldown.

## Blocked or waiting
- No device access: every DEVICE VERIFIED item.
- Owner answers: Q-SS-1, Q-SS-2, Q-W11-1, Q-W11-2, Q-W10-5 (U-35); web OTP guard configuration (U-11).
- Approvals: merges, migrations, suppression of the 52 notices, any Supabase project change, builds for distribution.
- Already recorded: the GitGuardian alert and history questions (owner decision C).
