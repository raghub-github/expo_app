# Unresolved Issues

## SEC-06 — Where the session token lives on the device (Blocked: owner decision)

**Today.** The session JSON (including the access token) is kept in MMKV (unencrypted) and
AsyncStorage so a cold start can read it synchronously and show the signed-in home at once;
the token is also in SecureStore. Android app-data backup is on; the generated manifest
references SecureStore backup-exclusion rules, but the MMKV/AsyncStorage copies are not
excluded.

**Options.**

| Option | Exposure | Startup | Effort / risk |
|---|---|---|---|
| A. Token only in SecureStore; MMKV keeps non-secret session fields | Lowest | First signed-in request waits for a SecureStore read (can take seconds on some Android Keystores) | M; risk of cold-start 401s/logouts unless every request awaits the token — needs careful device testing |
| B. Keep the sync session, exclude MMKV + AsyncStorage files from Android backup (config plugin) | Backup vector closed; rooted-device exposure remains | Unchanged | S; needs an EAS build; reinstall no longer restores app data (users sign in again) |
| C. Encrypted MMKV with a key kept in SecureStore | Low | Key read is async → same wait as A on cold start | M |
| D. Accept as is (document) | Unchanged | Unchanged | — |

**Recommendation:** B now (cheap, no startup cost), A later together with the Phase 06
startup-graph work, where the token read can be overlapped with other startup I/O.

## SEC-05 (part) — Store list per-client limits (Deferred with justification)

`GET /v1/merchants` and `GET /v1/stores/nearby` can call Mapbox Matrix. They are the main home
feed, already have a ~550 m / 60 s cell cache, and a per-IP limit set without traffic data
could throttle real customers behind carrier-grade NAT. Next: size from nginx access logs and
Mapbox statistics (Phase 02, NET-04), then add limits and/or a longer cache.

## OFF-02 — Concurrent checkouts and offer usage limits (Confirmed, residual)

Two pending checkouts created at the same time can both pass an offer's usage gate; usage is
recorded at placement. Same as existing offers. Fix belongs with the Phase 08 billing work
(reservation at pending time or a database constraint).

## OFF-03 — Bill preview accepts a display-only waiver flag (Confirmed, low)

Placement does not pass it, so it cannot change a charge. Remove or restrict in Phase 08.

## Older parcel app builds

Builds before Phase 01 do not opt in to the shown-fare guard; they are priced on the server
route and see the real total on the searching screen. Resolved for new builds; old builds
age out.

## Device verification

All Phase 01 app changes need an EAS build and the runbook §10 checks (owner action).

## DB-01 — Database client under heavy concurrency (pre-existing, fix built)

Under heavy concurrent database work some queries could stall for a long time (details in
the private audit notes). The fix is built and tested on branch
`fix/db-query-admission-gate`. It adds a query admission gate in the database client
(reports/DB-01.md). Status: automated tests passed. Because it changes how every backend
database call is scheduled, it waits for owner approval to merge and deploy. Kill switch
after deploy: `DATABASE_QUERY_GATE=off`.

Once it is live, Phase 02's sequential menu and item-options reads can be revisited.
That would be a separate change with its own measurements.

## PERF-ETAG-01 — Menu version changes on every store status refresh (pre-existing)

The store status refresh (every 30 s, and on menu reads) rewrites live-status columns on
the store row, which moves the store's `updated_at`, which is part of the menu version.
So the menu ETag changes every few minutes even when nothing on the menu changed, and the
app re-downloads the full menu instead of getting a 304. Options: write the status
columns only when they change, or leave live status out of the menu version (the app
already refreshes live status separately). Needs an owner decision because the menu
response carries open/closed status.
