# Rollback Plan

## DB-01 — query admission gate

No migrations, no API changes.

| Situation | Action |
|---|---|
| Unexpected 503 "Database is busy" or slower requests after deploy | Set `DATABASE_QUERY_GATE=off` in the backend environment and restart the container (previous behaviour, no redeploy needed) |
| Queue waits too short or too long | Set `DATABASE_QUERY_QUEUE_TIMEOUT_MS` (1,000–120,000) and restart |
| Any other problem | Redeploy the previous image tag via the normal deploy workflow (after a manual container recreate, reload nginx) |

## Phase 02

No migrations. Backend: redeploy the previous image tag. Compression alone can be
disabled by removing `app.register(responseCompression)` in `backend/src/index.ts`. SQL
reads fall back to REST automatically on any error. App changes ship with the next EAS
build; old and new app builds work with both backend versions.

## Phase 01

No migrations, so every rollback is a code rollback.

| Component | How to roll back | Side effects |
|---|---|---|
| Backend | Redeploy the previous image tag (`ghcr.io/…/gm-backend:<previous sha>`) via the normal deploy workflow; after a manual container recreate, reload nginx (see ops notes) | Old behaviour returns, including client-trusted distance and unverified checkout adjustments |
| Customer app | Ship the previous EAS build / OTA channel | New builds' extra request fields (`stops`, `dropLat/Lng`, `strictFareCheck`) are optional on the server, so old and new app builds work against both backend versions |
| Rate limits only | Remove `config: { rateLimit: QUOTE_RATE_LIMIT }` from the quote routes | — |
| Routing outage in production | Bookings show "try again" (503) until Mapbox/OSRM answer. If a long outage needs bookings to continue, roll back the backend image (there is deliberately no straight-line fallback switch) | Revenue risk during outage vs. mispriced trips; owner decision |

### Compatibility matrix

| | Backend before | Backend after |
|---|---|---|
| App before | today's behaviour | works: server routes trips; quotes without stops show the app's km (display only); bookings verified |
| App after | works: the older backend's Zod schemas strip the new optional fields (`stops`, `dropLat/Lng`, `strictFareCheck`) | full behaviour |

### Older `POST /v1/orders` retirement

1. Phase 01 (this branch): unpaid creation refused; every call logged as
   `legacy order placement endpoint used`.
2. After the next customer app release + 30 days, check the logs. If there are no calls,
   return 410 for all calls (owner approval: breaking change for any unknown client).
3. Then remove the handler and its schema.
