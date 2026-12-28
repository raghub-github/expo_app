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

All production database and Redis access in this pass was read-only (SQL in read-only transactions; Redis `INFO`, `SCAN` and `TTL`; HTTP GET), except two owner-approved writes on 2026-12-28: migration 0677 (23:40 UTC) and the suppression of the 52 outbox notices (23:44 UTC).

On 2026-12-28 the owner approved the merge sequence #393 → #391 → #392 → #390 → #394 and one internal customer preview build:
- #390–#393 were merged in that order;
- #393 and #390 were deployed by their normal workflows;
- one preview APK was built.

Later the same day the owner approved, one step at a time, merging #395, applying its migration 0677 in production, and suppressing the 52 outbox notices; all three were done and verified (record: `OUTBOX_REMEDIATION.md`). Nothing was refunded or distributed, and no other migration ran. Evidence for each merge: `GATIMITRA_PRODUCTION_DEPLOYMENT_STATUS.md`.

## Results by phase

| # | Phase | Outcome | Status |
|---|---|---|---|
| 1 | Branch & migration reconciliation | 293 branches classified (`GATIMITRA_BRANCH_INTEGRATION_REGISTER.md`). The one branch with unmerged work was reconciled into #390. Migration report written (`GATIMITRA_MIGRATION_RECONCILIATION.md`, in #390) | **MERGED + DEPLOYED** (#390, no migration run) |
| 2 | Android Razorpay | Release builds already contain the native SDK. Real payments are native; the WebView served only test payments. #391 removes the Android WebView fallback and adds diagnostics (`GATIMITRA_ANDROID_RAZORPAY_VERIFICATION.md`) | **MERGED** (#391); in preview build `9065bfe2`; DEVICE NOT VERIFIED |
| 3 | Startup & home loading | Not changed in this pass. Earlier work (#368/#369/#371) is deployed. No new device measurements | NOT VERIFIED |
| 4 | Store images | **Production defect found and fixed:** resized images were redirected to an unsigned URL that R2 refuses (400), so cards showed either the multi-MB original or nothing. Fixed in #393. After deploy, all 5 measured banners return a real 240 px WebP of 7.7–15 KB | **MERGED + DEPLOYED + measured**; device timing NOT VERIFIED |
| 5 | Navigation, rendering, API latency | Polling cut on four screens; reconnect refetch; duplicate store-page push fixed (#392) | **MERGED**; DEVICE NOT VERIFIED |
| 6 | Customer outstanding defects | D-1…D-7 and the finished-ride fare poll (#392) | **MERGED** (main 518/518); DEVICE NOT VERIFIED |
| 7 | Backend/DB/realtime | Realtime cost analysed per published table. The code lever (`STORE_SCHEDULE_CONDITIONAL_WRITES`) waits on Q-SS-2. A project-level change needs approval. Redis is well within its plan | Verified (read-only); no change made |
| 8 | Financial & operational blockers | Order 26: Razorpay **test-mode** payment, so no money owed. 52 outbox events: after the evidence pack and dry run (private) and the reversible audited procedure (#395), the owner approved each step; #395 merged, 0677 applied and the 52 suppressed with one audit row each (2026-12-28 23:44 UTC). Money questions found on the way: M-17, M-18, M-19 (open). OTP limiter deployed but no runtime evidence. financial-rule-worker still stopped | Outbox: **MERGED**, 0677 applied, suppression done and verified; OTP NOT VERIFIED |
| 9 | Rider & merchant regression | No code changed in those apps. The rider "accept lost to cancellation" message waits on Q-W11-2 | NOT VERIFIED (device) |
| 10 | Dashboard & websites | #390 reviewed and deployed: celebrations APIs answer 401 without a session; hourly export scoped by analytics access; parameterised queries; no raw HTML. All sites healthy after both deploys | **DEPLOYED**; signed-in browser check NOT VERIFIED |
| 11 | Benchmarks | Measured and derived numbers only (`GATIMITRA_PERFORMANCE_BEFORE_AFTER.md`). No load test, no capacity claim | partial |
| 12 | Merge | #393, #391, #392, #390 merged in the approved order; CI on main passed after each (one run superseded by concurrency, covered by the next) | **MERGED**; #394 last; #395 merged afterwards (`f74fab5d`, owner-approved) |
| 13 | Deploy | backend-deploy ×3 (the third after #395: no runtime change) and dashboard-deploy succeeded; health verified after each. Migrations: only 0677, applied separately with the owner's approval | **DEPLOYED** |
| 14 | Android builds & device tests | Internal preview build `9065bfe2` from `68b0364b` (production backend; no distribution). No device attached | build **FINISHED** and statically verified (native Razorpay present, #391/#392 in the bundle, no secrets); device NOT VERIFIED |

## Key findings
1. **Resized store images were broken in production; fixed and deployed (#393).**
   - Before, five store banners were measured. A sized request either downloaded the original (55 KB to 1.9 MB) or got HTTP 400 once the resized copy existed.
   - Cause: the configured public base for resized images is R2's private API endpoint, so unsigned links were refused.
   - #393 signs those links and stops caching the broken redirect for a week.
   - After deploy, each banner returns a 240 px WebP of 7.7–15 KB.
2. **Order 26's ₹314.34 was a test payment.** It was made with Razorpay's test UPI handle. So were all the other captured-but-unrefunded payments behind the 52 held notices. The live Razorpay payments in that set were all refunded at the gateway, and the GatiCash payments were refunded to the wallet. One wallet order shows a partial refund, an open owner question (M-17). Otherwise no customer is owed money from these events. The refund had failed because no payment id was recorded in August. Today's refund code finds the id, or credits the wallet, and never calls Razorpay with an empty id.
3. **The WebView checkout was only ever used for test payments.** Every real customer payment went through the native Razorpay SDK. This corrects an earlier statement in #391.
4. **Realtime's database cost is mostly its own polling cadence.** The two store tables account for 98.5 % of published writes because the schedule engine rewrites rows every tick (~119/hour each now). Conditional writes would remove that, but the bigger saving needs a Supabase project decision.
5. **The finished-ride screen polled every 3 s indefinitely.** It now checks 142 times in the first 30 minutes, then stops, with a manual check button.

## Device checklist (preview build `9065bfe2`; production backend, so no completed payments)
- **Payments** (`GATIMITRA_ANDROID_RAZORPAY_VERIFICATION.md`): the native sheet opens for UPI, card and netbanking; cancelling charges nothing. Kill-and-resume and forced-failure checks need a test-backend build, because a completed payment on this build is real money and is not authorised.
- **Ride fare screen:** 3 s → 10 s → 30 s, then the "stopped checking" line and the button. The button restarts checking; leaving and returning restarts it too.
- **Pending payment:** cold start offline keeps the pending payment; a second account does not see it.
- **Ticket chat:** "Live" badge with 30 s polling; realtime off gives 4 s.
- **Notifications:** opening one from the list makes no inbox request; from a push it loads as before.
- **Reconnect:** airplane mode on, then off, refreshes the visible screen once; offline screens still show their error state.
- **Store links:** a restaurant link opens one store page (Back returns to where you were), both cold and warm.
- **Store images:** cards load small WebP images.
- **OTP:** two quick OTP requests on an owner phone: the second is refused with a cooldown.

## Blocked or waiting
- No device attached (`adb devices` empty, 2026-12-28): every DEVICE VERIFIED item.
- Owner answers: Q-SS-1, Q-SS-2, Q-W11-1, Q-W11-2, Q-W10-5 (U-35); web OTP guard configuration (U-11).
- Approvals:
  - undoing the outbox suppression (the restore script), if ever wanted;
  - the pending backend migrations;
  - any Supabase project change;
  - distribution of any build;
  - a public image domain (M-20).
- Owner questions from the evidence pack: order 74 partial wallet refund (M-17); merchant-ledger debits on deleted orders (M-18); dead customer refund push (M-19).
- Already recorded: the GitGuardian alert and history questions (owner decision C).
