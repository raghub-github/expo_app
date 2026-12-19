# API Coverage

Endpoints changed or reviewed by the programme. Compatibility = what installed app versions see.

| Endpoint | Change | Phase | Compatibility | Status |
|---|---|---|---|---|
| `POST /v1/orders/pending` | Checkout metadata validated with a strict schema; offer-unlock adjustment re-derived on the server; 400 `INVALID_CHECKOUT_METADATA` / `CHECKOUT_OFFER_CHANGED` | 01 | Same request shape; old apps get a readable 400 instead of a silent mismatch | Automated tests passed |
| `POST /v1/orders` (older single-call) | Refuses unpaid creation (400 `PAYMENT_REQUIRED`); logs every use | 01 | No current app calls it; paid legacy calls unchanged | Automated tests passed |
| `POST /v1/rides` | Fare km from the server route; 503 `ROUTE_UNAVAILABLE`; `tripKm` no longer required; error body `{error: message, message, code}`; unexpected errors generic | 01 | Request shape unchanged (fields only relaxed); `code` now present on 400/403 | Automated tests passed |
| `POST /v1/rides/quote`, `POST /v1/rides/quote-batch` | Server-routed km; optional `stops`; `tripKm` optional; 503 when no route and no app km; 240/min/IP | 01 | Old builds (no `stops`) keep working and see their own longer km | Automated tests passed |
| `POST /v1/parcel` | Fare km from the server route; optional `strictFareCheck`; offer discount recorded from the server bill; generic unexpected errors | 01 | Old builds unaffected by the new guard (opt-in) | Automated tests passed |
| `POST /v1/parcel/quote-batch` | Optional `dropLat`/`dropLng` → server-routed km; `tripKm` optional when drop sent; 240/min/IP | 01 | Old builds (pickup + km) keep working | Automated tests passed |
| `GET /v1/merchants`, `GET /v1/stores/nearby` | Reviewed for paid routing; per-route limit deferred (ADR-006) | 01 | — | Deferred with justification |
| All other customer endpoints | — | 02–14 | — | Not started |
