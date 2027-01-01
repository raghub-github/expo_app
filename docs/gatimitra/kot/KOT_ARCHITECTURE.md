# KOT print engine — architecture

Status vocabulary used in these documents: IMPLEMENTED, TESTED, MERGED, DEPLOYED, DEVICE VERIFIED,
BLOCKED, PENDING APPROVAL, NOT VERIFIED.

| Item | Status |
| --- | --- |
| Database layer (migration 0678) | IMPLEMENTED, TESTED (PostgreSQL integration tests). Applied in production; the engine is off |
| Separate ticket printers (migration 0683) | IMPLEMENTED, TESTED. Not applied in production: PENDING APPROVAL |
| Backend service, sweep, HTTP API (merchant app + Partner Site scopes) | IMPLEMENTED, TESTED. Off unless `KOT_PRINT_ENGINE=on` |
| Ticket snapshot, Manager + Kitchen templates, ESC/POS encoder, job runners | IMPLEMENTED, TESTED (simulated printer only) |
| Merchant app: printing settings, print agent (system print dialog, simulated printer) | IMPLEMENTED, typechecked, bundled for Android and iOS (`expo export`). NOT VERIFIED on a device; not in any app build yet |
| Merchant app: Bluetooth Classic / BLE / USB / network ESC/POS adapters | NOT IMPLEMENTED. Design: [NATIVE_PRINTER_ADAPTER_PLAN.md](NATIVE_PRINTER_ADAPTER_PLAN.md) (separate PR and app build: PENDING APPROVAL) |
| Partner Site: printing page, server proxy (per-user request budget, change log), "this browser prints" agent | IMPLEMENTED, typechecked, built. NOT VERIFIED in a browser with a printer. Limits: [BROWSER_PRINTING.md](BROWSER_PRINTING.md) |
| Existing manual "Print KOT" audit: order must belong to the store | Fixed in a separate pull request (backend, Partner Site, dashboard), independent of this one |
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
     • writes the engine heartbeat the trigger checks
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
  fail an acceptance. The sweep creates any job the trigger missed, with the same idempotency key;
- **no backlog while the engine is off:** the trigger records a job only while the backend sweep is alive
  (`kot_print_engine_state.last_sweep_at` within 10 minutes), and the sweep repairs missed acceptances only
  since `alive_since`. Applying 0678 before the engine is on, or leaving the engine off, creates nothing that
  could print later;
- **no late automatic prints:** an automatic job that has not been sent within 30 minutes of its creation (or
  of a person last releasing it) is never sent on its own. It waits as `WAITING_FOR_APPROVAL` /
  `AUTO_PRINT_WINDOW_PASSED` for a person to press "Print now". A printer or phone that comes back after
  hours therefore never prints a pile of old KOTs.

Order acceptance and financial logic were not changed. The only backend change outside the module exports
an existing bill-line helper so the snapshot shows the same amounts as the merchant bill.

## 3. Data model (migration 0678)

| Table | Purpose |
| --- | --- |
| `store_print_devices` | Devices (app installs, browsers) registered for a store: platform, name, last heartbeat, revoked |
| `store_printers` | Printers, each attached to one host device: connection type, protocol, paper width, status. Stores a device-local key, never a Bluetooth address, PIN or pairing secret |
| `store_print_settings` | Per store: automatic printing on/off, Manager / Kitchen ticket on/off, default printer, failover policy (MANUAL), staff may reprint; with 0683 a printer and copies per ticket |
| `store_print_remote_grants` | "Always allow" grants: this device may print orders accepted elsewhere. Revocable, audited |
| `kot_print_jobs` | One row per logical print job (AUTO_ACCEPT, MANUAL_REPRINT, TEST_PRINT): tickets, tickets done, status, target printer/device, claim generation, lease, immutable snapshot |
| `kot_print_job_attempts` | One row per claim / dispatch attempt with outcome, error code and tickets written |
| `kot_print_job_events` | Append-only event log: every status change with actor type, actor id, device and reason |
| `kot_print_engine_state` | One row written by the backend sweep: `last_sweep_at`, `alive_since`. The acceptance trigger records a job only while the sweep ran in the last 10 minutes |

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

Nothing below has been done in production. Each step needs the owner's approval. The exact, step-by-step
sequence with checks and the disable / rollback procedures is in [ROLLOUT_RUNBOOK.md](ROLLOUT_RUNBOOK.md).

1. **Review and merge** the pull request. CI runs the unit tests, the package tests and the PostgreSQL
   integration tests (CI applies 0678 to a fresh database, rolls it back, re-applies it and applies it again).
2. **Deploy the backend with `KOT_PRINT_ENGINE` off.** Nothing changes: every KOT route answers 503 and no
   sweep runs.
3. **Apply 0678.** Safe at any time after step 2: with the engine off, the trigger records no jobs (liveness
   gate), so no backlog can build up. Existing accepted orders are never backfilled.
4. **Turn the engine on for the trial store** (`KOT_PRINT_ENGINE=on`, `KOT_PRINT_STORES=<store id>`,
   redeploy). The first sweep marks the engine alive; only acceptances from that moment, and only at listed
   stores, create jobs. `KOT_PRINT_STORES` unset means no store; `all` serves every store.
5. **First store:** one store with a registered printer phone or browser, a default printer and "Always
   allow" on its device; verify with a test print and a real order
   ([PHYSICAL_PRINTER_TEST_CHECKLIST.md](PHYSICAL_PRINTER_TEST_CHECKLIST.md)).
6. **Merchant app:** the printing section and agent ship in the next app build. Bluetooth / USB / network
   printers need native modules first ([NATIVE_PRINTER_ADAPTER_PLAN.md](NATIVE_PRINTER_ADAPTER_PLAN.md)).

**Turning it off:** set `KOT_PRINT_ENGINE` to anything else and redeploy. The API answers 503 and the sweep
stops; within 10 minutes the trigger stops recording jobs. Acceptances keep working throughout. Jobs recorded in
the last minutes before the switch-off never print later on their own (30-minute window). A store can also
switch automatic printing off in its settings; the trigger then creates no job for that store.

**Rollback:** `0678_kot_print_engine_rollback.sql` drops the triggers, functions and tables. It refuses to run
while any print job or event exists, so print history is never dropped by accident. After jobs exist, disable
instead (flag off, and if needed drop only the two `orders_food` acceptance triggers).

## 7. Owner decisions

D1–D8 are as the owner set them in the final review brief; D9–D10 are safety defaults added in that review and
need the owner's confirmation.

| # | Decision | Implemented |
| --- | --- | --- |
| D1 | Manager KOT | The existing KOT design and money block: item amounts, offers, charges, taxes, total and payment |
| D2 | Kitchen KOT | No customer name, phone or address, OTP, QR, payment or any amount. Keeps order id, items, quantities, customisations, add-ons, instructions and delivery / prep details |
| D3 | Automatic printing | Global flag OFF until approved. Once on, KOTs print only for stores with a configured, authorised route (default printer + allowed device). A store without one keeps its jobs pending (WAITING_FOR_PRINTER / WAITING_FOR_APPROVAL) and the app and website show a warning banner |
| D4 | Remote printing | Prints without a person only on the device that accepted the order, or on a device with "Always allow" (persistent, store-level, revocable), or after a one-time approval. Website and auto-accept acceptances have no accepting device, so they need "Always allow" on the printer's device; both apps show a banner with an "Always allow" button for the default printer's device. Without it, jobs wait for approval |
| D5 | Failover | Manual only. A job never moves to another printer by itself; "Print now" moves a waiting job to the printer in use now, and an uncertain (partial / unknown) job needs a duplicate-risk confirmation |
| D6 | Reprint | Owner and managers; staff only when "Staff can reprint" is on (default off). Every reprint is its own MANUAL_REPRINT job with its own attempts and events |
| D7 | Scope | Food orders only (`orders_food`). Parcel and person-ride orders have no `orders_food` row and get no KOT job |
| D8 | Order state | An unsent automatic job is cancelled when the order becomes CANCELLED, DELIVERED, RTO, READY_FOR_PICKUP or OUT_FOR_DELIVERY (reasons ORDER_CANCELLED / ORDER_FINISHED / ORDER_PROGRESSED). Jobs already dispatching, sent, partly printed, unknown, failed or done are never cancelled; attempts and events are kept. Manual reprints are not cancelled |
| D9 | Automatic print window (to confirm) | 30 minutes from the job's creation or from a person's last release. Outside it, an automatic job waits for "Print now" instead of printing by itself. Manual reprints and test prints have no window |
| D10 | Engine gaps (to confirm) | Acceptances made while the engine is off, or during a backend outage longer than 10 minutes, get no automatic KOT; the manual Print KOT button still works |
| — | iOS v1 | Network (Wi-Fi / LAN) ESC/POS first, once native support ships |
| — | "Sent, not confirmed" | TRANSPORT_WRITE_COMPLETED stays visible until someone confirms the paper |

## 8. Known limits

- Jobs reach the host device by polling (every 5 s while the app or page is open) after the sweep routes them
  (every 5 s). There is no push wake-up: a phone with the app in the background does not print, and both apps
  say so on the printing screen.
- A manual reprint waiting for an offline device prints when that device returns (no window); cancel it if it
  is no longer wanted.
- The merchant app agent runs only in the foreground.
- The Partner Site agent runs only while the printing page is open in a visible tab.
- Concurrency (many devices claiming at once) is exercised for real only on CI PostgreSQL; local runs used a
  single connection.

## 9. Code map

| Path | What |
| --- | --- |
| `backend/drizzle/0678_kot_print_engine.sql` (+ `_rollback.sql`) | Schema, trigger, guards |
| `backend/drizzle/0683_kot_ticket_printers.sql` (+ `_rollback.sql`) | Separate printer and copies per ticket; two automatic jobs when the printers differ. Optional: without it the backend answers `ticketPrintersSupported: false` and everything else works |
| `backend/src/modules/kot-print/kot-print.service.ts` | Settings, devices, printers, routing, claims, reports, retries, reprints, sweep |
| `backend/src/modules/kot-print/kot-print.routes.ts` | HTTP routes (merchant and internal scopes) |
| `backend/src/modules/kot-print/kot-print.snapshot.ts` | Builds the v1 ticket snapshot from the order |
| `backend/src/modules/kot-print/external/` | Third-party adapter contract and mock adapters |
| `packages/kot-print/src/engine/` | Snapshot validator, templates, ESC/POS, HTML, adapters, runners, simulator |
| `apps/merchant_app/components/kotPrint/`, `lib/kotPrint/`, `services/kotPrintApi.ts` | App UI, agent, ledger, API client |
| `partnersite/src/app/mx/printing/`, `src/lib/kot-print/`, `src/app/api/merchant/kot-print/` | Partner Site page, browser agent, proxy |
