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
| PR CI | #390 9/9, #391 4/4, #392 4/4, #393 running at the time of writing | — | GitHub Actions |
| Preview APK native classes | dex scan of `d276a292` | native Razorpay bridge present | local, APK deleted |
| Production health | API, ws, website, rider web 200; admin and partner sites redirect to login | healthy | public GET |

## Not run / not verified
- Physical-device tests (customer, rider, merchant): **NOT VERIFIED**. No device access.
- Full backend suite and the real-PostgreSQL / real-Redis suites: not run locally (no Docker); they run in CI on each PR.
- Rider and merchant regression: no code changed in those apps in this work. Their CI typecheck runs on each PR. No device regression.
- Browser check of the dashboard celebrations screens: not done.
- Load or capacity tests: none. No user-count capacity is claimed.
