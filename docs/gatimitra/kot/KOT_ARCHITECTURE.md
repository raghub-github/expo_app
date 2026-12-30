# KOT print engine — architecture

Status vocabulary used in these documents: IMPLEMENTED, TESTED, MERGED, DEPLOYED, DEVICE VERIFIED,
BLOCKED, PENDING APPROVAL, NOT VERIFIED.

| Item | Status |
| --- | --- |
| Database layer (migration 0678) | IMPLEMENTED, TESTED (PostgreSQL integration tests). Not applied in production: PENDING APPROVAL |
| Backend service, sweep, HTTP API (merchant app + Partner Site scopes) | IMPLEMENTED, TESTED. Off unless `KOT_PRINT_ENGINE=on` |
| Ticket snapshot, Manager + Kitchen templates, ESC/POS encoder, job runners | IMPLEMENTED, TESTED (simulated printer only) |
| Merchant app: printing settings, print agent (system print dialog, simulated printer) | IMPLEMENTED, typechecked and bundled. NOT VERIFIED on a device |
| Merchant app: Bluetooth Classic / BLE / USB / network ESC/POS adapters | NOT IMPLEMENTED (need native modules and a new app build: PENDING APPROVAL) |
| Partner Site: printing page, server proxy, "this browser prints" agent | IMPLEMENTED, typechecked. NOT VERIFIED in a browser with a printer |
| Third-party order adapters | Contract + mock adapters only. No real Petpooja / Rebel / POS integration exists |
| Physical printer output | NOT VERIFIED — see [PHYSICAL_PRINTER_TEST_CHECKLIST.md](PHYSICAL_PRINTER_TEST_CHECKLIST.md) |

The feature is **not production-ready** on the strength of these tests: every print test used a simulated
printer.

## 1. What was there before (Phase 0 audit)

- `packages/kot-print` `buildKotHtml()` renders the existing KOT ("GatiMitra / KITCHEN ORDER TICKET") as HTML.
  It shows no money, but does show customer name and phone, the pickup OTP / QR and the payment mode.
- Merchant app `lib/printKot.ts` and the Partner Site order pages print that HTML through the OS / browser
  print dialog when a person taps Print, and post an audit entry.
- The KOT number is assigned when the order is created.
- The store's `thermal_printer_width_mm` (58 / 80) is the only printer setting.

**Why a KOT was generated but not printed:** printing needed a person to tap Print and then confirm the
system dialog. Nothing created a print job on acceptance and nothing routed a job to a printer. There was no
printer or device registry, no queue and no record of whether paper came out.

The existing manual print path is unchanged. The engine is a second, automatic path that reuses the same
KOT layout (the Manager ticket is the existing layout plus a money block).

## 2. Responsibilities

```
            ┌──────────── acceptance sources ────────────┐
 merchant app (Android/iOS)  Partner Site  backend auto-accept  dashboard  external adapters (future)
            │                    │                │               │               │
            └────────────────────┴───── UPDATE / INSERT orders_food (order_status → ACCEPTED) ──┘
                                              │   same transaction
                                              ▼
                     AFTER trigger gm_kot_enqueue_auto_job  →  kot_print_jobs (AUTO_ACCEPT, CREATED)
                                              │   visible only after COMMIT
                                              ▼
   backend sweep (every 5 s, distributed lock)                       backend HTTP API
     • builds the immutable ticket snapshot                          • settings, devices, printers
     • routes the job to the store's default printer                 • queue, history, events
     • expires leases, cancels unsent jobs of ended orders           • approve / retry / cancel /
     • repairs a missed acceptance (30-minute window)                  confirm-printed / reprint
                                              │
                                              ▼
              host device (the one the default printer is attached to)
     poll → claim (lease + fencing token) → render Manager + Kitchen → DISPATCHING gate → write → report
```

- **Backend coordinates.** Snapshot, the one automatic job, de-duplication, routing, leases, permissions,
  state, attempts, reprints, external sources. The backend never connects to a printer.
- **The device executes.** It discovers and connects to its printer, reports capabilities and heartbeats,
  claims jobs addressed to it, renders both tickets from the snapshot, prints them in order and reports
  only what it can prove.

### Why a database trigger creates the job

Orders are accepted by several writers: the backend status route (merchant app, auto-accept), the Partner
Site (its own route updates `orders_food` directly), the dashboard and future external sources. The only
place they all meet is the `orders_food` row. The trigger runs inside the accepting transaction, so:

- a job exists if and only if the acceptance commits, and no device can see it before the commit;
- `UNIQUE (orders_core_id) WHERE job_kind = 'AUTO_ACCEPT'` plus a unique idempotency key
  (`auto:<orders_core_id>`) with `ON CONFLICT DO NOTHING` make a second automatic job impossible: retries,
  double taps, two devices, webhook redelivery and unrelated later updates all hit the same row;
- the trigger body runs in an exception block and only raises a WARNING, so printing can never block or
  fail an acceptance. The sweep creates any job the trigger missed, with the same idempotency key.

Order acceptance and financial logic were not changed. The only backend change outside the module exports
an existing bill-line helper so the snapshot shows the same amounts as the merchant bill.

## 3. Data model (migration 0678)

| Table | Purpose |
| --- | --- |
| `store_print_devices` | Devices (app installs, browsers) registered for a store: platform, name, last heartbeat, revoked |
| `store_printers` | Printers, each attached to one host device: connection type, protocol, paper width, status. Stores a device-local key, never a Bluetooth address, PIN or pairing secret |
| `store_print_settings` | Per store: automatic printing on/off, Manager / Kitchen ticket on/off, default printer, failover policy (MANUAL), staff may reprint |
| `store_print_remote_grants` | "Always allow" grants: this device may print orders accepted elsewhere. Revocable, audited |
| `kot_print_jobs` | One row per logical print job (AUTO_ACCEPT, MANUAL_REPRINT, TEST_PRINT): tickets, tickets done, status, target printer/device, claim generation, lease, immutable snapshot |
| `kot_print_job_attempts` | One row per claim / dispatch attempt with outcome, error code and tickets written |
| `kot_print_job_events` | Append-only event log: every status change with actor type, actor id, device and reason |

Guard rails enforced in the database (not only in code):

- allowed status transitions ([PRINT_JOB_STATE_MACHINE.md](PRINT_JOB_STATE_MACHINE.md));
- the snapshot is immutable once written; a claim needs a snapshot, a device and a lease;
- the claim generation (fencing token) only moves forward, by exactly one per claim;
- a ticket recorded as printed cannot be un-recorded; COMPLETED needs every ticket recorded;
- the event log cannot be updated, deleted or truncated;
- only a MANUAL_REPRINT job can point at an original job (`reprint_of_job_id`), so a reprint can never be
  mistaken for, or replace, the automatic job;
- row-level security is on and client roles (`anon`, `authenticated`) have no access to any print table.

Customer phone, address and pickup codes live only inside the job snapshot, which is returned only to the
claiming host device. Job lists, history and events carry no customer contact data.

## 4. API

The backend mounts the same route table twice:

| Caller | Base path | Authentication |
| --- | --- | --- |
| Merchant app | `/v1/merchant-partner/stores/:storeId/print/…` | Merchant session token; store must be in the token's scope |
| Partner Site (server side only) | `/v1/internal/kot-print/stores/:storeId/print/…` | Internal service secret + actor headers set by the Partner Site server after its own store-access check |

The browser never sees the internal secret: it calls `/api/merchant/kot-print/<path>?storeId=…` on the Partner
Site, which checks the signed-in user's access to the store, decides the role and forwards only an
allow-listed set of paths. Roles are given on positive evidence only: invited managers / staff of that store
keep their role, the store's owner is OWNER, and anyone else who can open the store (platform staff, assigned
area managers) is a read-only viewer.

Main routes (relative to `…/print`): `GET overview`, `PUT settings`, `POST devices/register`,
`POST devices/heartbeat`, `POST devices/:id/revoke`, `POST|DELETE devices/:id/remote-print`, `POST printers`,
`DELETE printers/:id`, `POST printers/:id/test`, `GET jobs`, `GET jobs/:id/events`,
`POST jobs/:id/{approve|retry|cancel|confirm-printed}`, `POST reprint`, and for host devices
`GET device/jobs`, `POST device/jobs/:id/claim`, `POST device/jobs/:id/report`.

Every route answers 503 `kot_print_engine_disabled` while `KOT_PRINT_ENGINE` is not `on`.

## 5. Permissions

| Action | OWNER | MANAGER | STAFF | Partner Site: platform staff, area managers |
| --- | --- | --- | --- | --- |
| View settings, printers, devices, queue, history | yes | yes | yes | yes (read-only) |
| Change settings, default printer, add / remove printers, test print | yes | yes | no | no |
| Approve remote print (once / always), revoke a grant, revoke a device | yes | yes | no | no |
| Cancel an unsent job | yes | yes | no | no |
| Retry a failed / unknown job, reprint | yes | yes | only if "staff can reprint" is on | no |
| Confirm "paper is fine" | yes | yes | yes | no |
| Register this device, heartbeat, claim and report jobs addressed to it | yes | yes | yes | no |

A device id is chosen by the client install and is trusted only within the store's own sign-in boundary: any
signed-in member of the store can register a device. Revoking a device stops it from claiming; only an owner
or manager can register a revoked device again.

## 6. Rollout and migration plan

Nothing below has been done in production. Each step needs the owner's approval.

1. **Review and merge** the pull request. CI runs the unit tests, the package tests and the PostgreSQL
   integration tests (the migration is applied to a fresh database in CI).
2. **Before applying 0678 in production:** confirm the production migration history and that no table or
   function with these names exists; take or confirm a recent backup; check that `orders_food` and
   `orders_core` have the columns the trigger reads.
3. **Apply 0678 and enable the engine in the same window.** Once 0678 is applied, every acceptance records
   an automatic job even while the engine is off (default: automatic printing on). If the engine stays off for
   days, enabling it later routes every job whose order has not ended (orders stuck in a non-final status
   included). Either apply 0678 only when the engine is turned on, or cancel the backlog first (approval
   needed).
4. **Backend:** set `KOT_PRINT_ENGINE=on` and redeploy. The sweep starts with it.
5. **Partner Site:** needs `INTERNAL_API_TOKEN` (same value as the backend) and
   `GATIMITRA_BACKEND_API_URL`. Without the token the printing page shows "not switched on yet".
6. **Merchant app:** the printing section and agent ship in the next app build. Bluetooth / USB / network
   printers need native modules first ([PRINTER_COMPATIBILITY.md](PRINTER_COMPATIBILITY.md)).
7. **Hardware verification** with a real printer: [PHYSICAL_PRINTER_TEST_CHECKLIST.md](PHYSICAL_PRINTER_TEST_CHECKLIST.md).

**Turning it off:** set `KOT_PRINT_ENGINE` to anything else and redeploy. The API answers 503, the sweep stops,
and acceptances keep working (the trigger still records jobs). A store can switch automatic printing off in its
settings; the trigger then creates no job for that store.

**Rollback:** `0678_kot_print_engine_rollback.sql` drops the trigger, functions and tables. It refuses to run
while any print job or event exists, so print history is never dropped by accident.

## 7. Owner decisions (defaults chosen, to confirm)

| # | Decision | Default implemented |
| --- | --- | --- |
| D1 | Manager KOT content | Existing KOT layout + item amounts, offers, charges, taxes, total and payment |
| D2 | Kitchen KOT content | No amounts, no payment, no customer phone, no pickup OTP / QR; keeps customer name, items, notes |
| D3 | Automatic printing default | On for every store; with no printer the job waits (WAITING_FOR_PRINTER) |
| D4 | Remote printing | An automatic job prints without asking only on the device that accepted the order, on a device with "Always allow", or after a one-time approval by an owner/manager. Acceptances from the Partner Site and backend auto-accept have no accepting device, so they always count as remote |
| D5 | Failover | Manual only: a job never moves to another printer by itself |
| D6 | Reprint | Owner/manager; staff only when "staff can reprint" is on |
| D7 | Scope | Only food orders (`orders_food`) create automatic jobs |
| D8 | Expiry | Unsent automatic jobs are cancelled when the order is CANCELLED, DELIVERED or RTO. No time limit. Open question: should READY_FOR_PICKUP / OUT_FOR_DELIVERY also stop an unsent automatic KOT, or should old jobs need a confirmation before printing? |
| — | iOS v1 | Network (Wi-Fi / LAN) ESC/POS only, once native support ships |
| — | "Sent, not confirmed" | TRANSPORT_WRITE_COMPLETED stays visible until someone confirms the paper |

## 8. Known limits

- Jobs reach the host device by polling (every 5 s while the app or page is open) after the sweep routes them
  (every 5 s). There is no push wake-up: a phone with the app in the background does not print.
- The merchant app agent runs only in the foreground.
- The Partner Site agent runs only while the printing page is open in a visible tab.
- Concurrency (many devices claiming at once) is exercised for real only on CI PostgreSQL; local runs used a
  single connection.

## 9. Code map

| Path | What |
| --- | --- |
| `backend/drizzle/0678_kot_print_engine.sql` (+ `_rollback.sql`) | Schema, trigger, guards |
| `backend/src/modules/kot-print/kot-print.service.ts` | Settings, devices, printers, routing, claims, reports, retries, reprints, sweep |
| `backend/src/modules/kot-print/kot-print.routes.ts` | HTTP routes (merchant and internal scopes) |
| `backend/src/modules/kot-print/kot-print.snapshot.ts` | Builds the v1 ticket snapshot from the order |
| `backend/src/modules/kot-print/external/` | Third-party adapter contract and mock adapters |
| `packages/kot-print/src/engine/` | Snapshot validator, templates, ESC/POS, HTML, adapters, runners, simulator |
| `apps/merchant_app/components/kotPrint/`, `lib/kotPrint/`, `services/kotPrintApi.ts` | App UI, agent, ledger, API client |
| `partnersite/src/app/mx/printing/`, `src/lib/kot-print/`, `src/app/api/merchant/kot-print/` | Partner Site page, browser agent, proxy |
