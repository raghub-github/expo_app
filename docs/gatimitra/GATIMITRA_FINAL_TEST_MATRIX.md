# GatiMitra — Final Test Matrix (2026-12-28)

Only runs that happened are listed. Local runs were on Windows. Docker is unavailable on the host, so real-PostgreSQL and real-Redis suites run in CI only. "Sabotage" means a fix was deliberately broken to prove a test catches it. The file was then restored and checked with `cmp`.

| Area | What ran | Result | Where |
|---|---|---|---|
| Customer app: unit suite (main + #392) | `npm test` | **512/512 pass**, 0 skipped | local, run from `C:\` (a run from `c:\` shows 57 false failures from module-mock path casing; known environment issue, same code) |
| Customer app: typecheck (#391, #392) | `tsc -p tsconfig.json --noEmit` | 0 errors | local |
| Customer app: bundle (#391, #392) | `expo export --platform android` | exit 0 (13 MB Hermes bundle) | local |
| Customer app: #391 sabotage | Android policy rule removed | 1 test failed | local |
| Customer app: #392 sabotage (11) | fare poll forever / never stops; 401 definitive; pointer owner ignored; conditional clear; ticket 4 s; ruleset while covered; inbox owner ignored; no-internet Wi-Fi online; store pushed twice; queries pause | every one caught | local |
| Customer app: #391 unit suite | `npm test` | 498/498 | local |
| Backend: #393 | new `r2-derivative-redirect.test.ts` 5/5; `extractKeyFromSignedUrl.test.ts` 3/3; `tsc` 0 errors; 3 sabotages caught | pass | local |
| Dashboard: #390 | `npm test` 122/122 incl. 6 new celebration route tests; CI 9/9 | pass | local + CI |
| PR CI | #390 9/9, #391 4/4, #392 4/4 (and 4/4 again after main was merged in), #393 7/7 | pass | GitHub Actions |
| Customer app: #392 after merging main (with #391) | `npm test` / `tsc` / `expo export --platform android` | **518/518** (512 + #391's 6), 0 skipped; 0 errors; exit 0 (12.4 MB Hermes bundle). Main's customer-app tree at `68b0364b` is byte-identical to this tested tree | local, from `C:\` |
| Main after each merge | `ci` on `709a45dc`, `0b2bd299`, `68b0364b`; `pg-integration` on `68b0364b` | pass (the `ci` run on `329b4272` was cancelled by the workflow's concurrency rule; `68b0364b` contains it and passed) | GitHub Actions |
| Deploys | backend-deploy `709a45dc`, `68b0364b`; dashboard-deploy `68b0364b` | success; health checks after each (`GATIMITRA_PRODUCTION_DEPLOYMENT_STATUS.md`) | GitHub Actions + public GET |
| Images after #393 deploy | 5 production banners, sized request | 302 → 200 `image/webp`, 7.7–15 KB, exactly 240 px wide (WebP header) | production, GET only |
| Outbox audit/restore (#395) | `outbox-disposition.pg.test.ts` 8 + new `outbox-disposition-restore.pg.test.ts` 10 on in-memory PostgreSQL (PGlite 0.6.4, Supabase-style default grants) after CI's apply → rollback → re-apply → apply-again sequence | **18/18** locally; in CI on real PostgreSQL 17.6 (pg-integration and full suite) all 10 new tests and the 8 existing pass, and 0677 applies, rolls back, re-applies and re-applies idempotently; #395 CI 9/9 | local + GitHub Actions |
| Outbox #395 sabotage (8) | restore without settings; no RESTORE audit; restore keeping `published_at`; audit deletable; rollback without refusal; `anon` not revoked; no SUPPRESS audit; restore allowing a payload change | every one caught, files restored byte-identical | local |
| Preview APK native classes | dex scan of `d276a292` | native Razorpay bridge present | local, APK deleted |
| Preview APK `9065bfe2` (main `68b0364b`) | zip integrity; dex/manifest scan; bundle marker strings; secret-pattern scan | native bridge + `CheckoutActivity` present; #391 and #392 strings present; API host `api.gatimitra.com` (production); no secret values (only the public anon JWT) | local, APK deleted |
| Main after #395 (`f74fab5d`) | `ci` 52408822592; `pg-integration` 52408822518 (the 10 restore tests and 8 suppression tests on real PostgreSQL 17.6; other blocks 0 failures, skips are the long-standing schema-gap ones) | pass | GitHub Actions |
| 0677 production apply, rehearsal | same transaction wrapper on a local in-memory PostgreSQL with 0664 only: check, apply (committed, every verification true), second apply refused | pass | local (PGlite) |
| Suppression, rehearsal | same wrapper on a local in-memory PostgreSQL with 0664 + 0677 and 52 synthetic events (same id fingerprint): check, apply (52 suppressed, 52 audit rows from one transaction, content fingerprint unchanged), second apply refused | pass | local (PGlite) |
| 0677 and suppression in production | pre-checks and verification inside each transaction; afterwards the read-only verification queries of `OUTBOX_REMEDIATION.md` step 4 | all as expected (`OUTBOX_REMEDIATION.md` execution record) | production, owner-approved |
| Production health | API, ws, website, rider web 200; admin and partner sites redirect to login | healthy | public GET |

## Not run / not verified
- Physical-device tests (customer, rider, merchant): **NOT VERIFIED**. No device was attached (`adb devices` empty on 2026-12-28).
- Full backend suite and the real-PostgreSQL / real-Redis suites: not run locally (no Docker); they run in CI on each PR.
- Rider and merchant regression: no code changed in those apps in this work. Their CI typecheck runs on each PR. No device regression.
- Browser check of the dashboard celebrations screens: not done.
- Load or capacity tests: none. No user-count capacity is claimed.
