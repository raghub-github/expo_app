# Testing without a printer

Everything in this document runs without a physical printer. Passing it does **not** mean real printers work:
see [PHYSICAL_PRINTER_TEST_CHECKLIST.md](PHYSICAL_PRINTER_TEST_CHECKLIST.md) for what remains.

## Suites

| Suite | Where | Runs in CI | Needs |
| --- | --- | --- | --- |
| Templates, ESC/POS, snapshot validator, job runners, simulated printer | `packages/kot-print/src/engine/*.test.ts` | `ci.yml` → kot-print engine tests | Node only |
| Native-adapter rules: `DLE EOT` and USB port-status decoding, confirmation rule, printer profiles and fallbacks, network address rules, error mapping, base64 | `packages/kot-print/src/engine/nativeSupport.test.ts` | same | Node only |
| Android printer module compiles | `apps/merchant_app/plugins/android-src/gmprinter/*.java` | EAS Android build (merchant) | EAS; locally `javac` against `android.jar` (API 35) + `react-android` 0.81.5 + `androidx.core` |
| Snapshot builder (backend) | `backend/src/modules/kot-print/kot-print.snapshot.test.ts` | backend unit tests | Node only |
| Routing decision (window, approval, device freshness) | `backend/src/modules/kot-print/kot-print.route-decision.test.ts` | backend unit tests | Node only |
| Partner Site proxy request budget | `partnersite/src/lib/kot-print/proxy-rate-limit.test.ts` | `ci.yml` → kot-print engine tests | Node only |
| Third-party adapter contract | `backend/src/modules/kot-print/external/external-order-adapter.test.ts` | backend unit tests | Node only |
| Database layer: trigger, uniqueness, state machine, guards, RLS | `kot-print-db.pg.test.ts` | `pg-integration.yml` (after pending migrations), `backend-full-suite.yml` | PostgreSQL with 0678 |
| Service: routing, claims, leases, retries, reprints, sweep, isolation | `kot-print-service.pg.test.ts` | same | PostgreSQL with 0678 |
| HTTP API: auth, scopes, flag, Partner Site internal scope | `kot-print-routes.pg.test.ts` | same | PostgreSQL with 0678 |
| Existing manual Print KOT audit: order must belong to the store (separate PR) | `backend/src/modules/merchant-partner/merchant-kot-print-audit.pg.test.ts` | `pg-integration.yml` | PostgreSQL |

Commands:

```sh
# package (from packages/kot-print)
npm test

# backend unit tests (from backend)
npx -y node@22 --import tsx/esm --test src/modules/kot-print/kot-print.snapshot.test.ts \
  src/modules/kot-print/kot-print.route-decision.test.ts \
  src/modules/kot-print/external/external-order-adapter.test.ts

# Partner Site proxy budget (from the repo root)
node --import tsx --test partnersite/src/lib/kot-print/proxy-rate-limit.test.ts

# backend database tests (from backend) — a LOCAL disposable database with migration 0678 applied
DB_INTEGRATION_URL=postgres://<user>:<pass>@127.0.0.1:<port>/<db> \
  npx -y node@22 --import tsx/esm --test --test-concurrency=1 \
  src/modules/kot-print/kot-print-db.pg.test.ts \
  src/modules/kot-print/kot-print-service.pg.test.ts \
  src/modules/kot-print/kot-print-routes.pg.test.ts
```

The database tests import `test-support/pg-test-env.ts` first. It refuses any non-local database URL, sets
placeholder (test-only) auth settings and removes Redis settings, so the tests can never reach a shared or
production system. All data is synthetic and every row is tagged with a per-run id.

In CI the `pg-integration` job builds the schema from the frozen baseline, applies the pending migrations
(0678 included), rolls each back and re-applies it, then runs these files on PostgreSQL 17. Concurrency tests
(many claims or acceptances at once) only exercise real parallelism there; a single-connection local database
runs them one after another.

## Simulated printer

`SimulatedPrinter` (`packages/kot-print/src/engine/simulatedPrinter.ts`) implements the same `PrinterAdapter`
contract as a real transport. It records every byte it receives and can be told to fail:

| Fault | Behaviour |
| --- | --- |
| `none` | Connects, accepts every write, answers status |
| `not_found` | Discovery finds nothing; connect fails NOT_FOUND |
| `pairing_failed` | `pair()` fails |
| `permission_denied`, `bluetooth_off`, `out_of_range`, `connect_timeout`, `offline`, `busy` | Connect fails with that code |
| `paper_out`, `cover_open` | Status reports the problem; writes are rejected with 0 bytes |
| `paper_jam` | Status reports a generic error state; writes are rejected with 0 bytes |
| `write_fails_before_send` | The Nth write is rejected before any byte is sent |
| `disconnect_mid_write` | Half of the Nth write is sent, then the link drops (bytes known) |
| `write_timeout_unknown` | The Nth write times out after starting (bytes unknown) |
| `paper_out_after_write` | Every write succeeds, then the status says paper ran out |
| `no_status` | Status queries are not answered |

`faultOnWrite` picks the write the fault hits (1 = Manager KOT, 2 = Kitchen KOT).

In the merchant app, "Add simulated printer" registers a SIMULATED printer that prints nothing and shows the
last outputs as text, so the whole flow (accept → route → claim → render → report → history) can be tried on a
phone with no printer.

## Brief's fake-printer list → coverage

| Failure mode | Covered by |
| --- | --- |
| Successful connection | runner: happy path (PRINTER_ACKNOWLEDGED); service: accepted on the printer |
| Printer not found | runner: before dispatch (`not_found`) |
| Pairing failure | simulator fault `pairing_failed`. The runner does not pair (pairing is a settings step), so it is exercised only at the adapter level |
| Disconnection | runner: link lost in the middle of the first ticket |
| Printer busy | runner: before dispatch (`busy`) |
| Out of paper | runner: before dispatch (`paper_out`); printer reports a fault after receiving everything |
| Paper jam | runner: before dispatch (`paper_jam`) |
| Write failure | runner: write rejected before any byte |
| Partial ticket write | runner: link lost mid-write; manager printed, kitchen rejected / timed out |
| Manager OK, Kitchen fails | runner: PARTIALLY_PRINTED with MANAGER recorded; retry sends only KITCHEN |
| Device app termination | runner: app killed during dispatch; document runner: offline final report re-sent |
| Reconnection | service: heartbeat with the printer back requeues; host comes back online |
| Duplicate event delivery | db: repeated acceptances; adapters: redelivery processed once |
| Lost acknowledgement | runner and document runner: final report lost and re-sent later |
| Ambiguous print result | runner: write timeout → OUTCOME_UNKNOWN; service: silent dispatch → OUTCOME_UNKNOWN, never reassigned |
| Stale device heartbeat | service: host device offline → WAITING_FOR_DEVICE |
| Competing device claims | runner: two devices race; service: 6 concurrent claims → 1 winner; db: concurrent acceptances |
| Manual reprint | service: reprint test |
| Store switching | service: store isolation; routes: store scope (403 / 404). The app's store switch itself is UI, NOT VERIFIED |
| Printer removal during a job | service: removing a printer / revoking its device |

## Mandatory scenarios → tests

| # | Scenario | Test (file: test name, abbreviated) |
| --- | --- | --- |
| 1 | One store, one device, one printer | service: accepted on the printer |
| 2 | One device, two printers | service: removing a printer… (second printer made default, routed, removed, re-routed) |
| 3 | Printer on B, accepted on A | service: accepted on another device… |
| 4 | Two devices claim one job | service: claims are fenced…; runner: two devices race |
| 5 | Android and iOS on one store | Covered as two devices (platform is a label in routing). Not run on real phones: NOT VERIFIED |
| 6 | Same order accepted from app and website | db: concurrent acceptances of one order; repeated / later updates |
| 7 | Automatic acceptance | service: acceptance with no accepting device needs approval (remote rule). The auto-accept job itself writes the same row as any acceptance |
| 8 | Repeated acceptance request | db: repeated, later and unrelated updates never add a second job |
| 9 | Duplicate webhook | adapters: redelivery processed once; service: GatiMitra + mock POS = one job |
| 10 | Cancelled before acceptance | db: rejected, cancelled and never-accepted orders get no job |
| 11 | Accepted then cancelled | db: keeps its job as history; service: sweep cancels the unsent job, never one already sent |
| 11a | Order state after acceptance (D8) | service: every order status × every pre-dispatch job state (cancelled only for CANCELLED, DELIVERED, RTO, READY_FOR_PICKUP, OUT_FOR_DELIVERY); dispatching / sent / partial / unknown / failed / done jobs never cancelled, attempts and events kept |
| 11b | Engine off, then on | db: no sweep in 10 minutes → no job; missing state row → no job; service: no backfill of orders accepted before the engine came back |
| 11c | Automatic print window | unit: route decision; service: past-window jobs not offered or claimable, need "Print now" (staff 403), old approvals do not carry over, retry restarts the window, manual reprints have no window |
| 12 | Printer offline | runner: before-dispatch faults; service: printer unavailable at claim |
| 13 | Device offline | service: host device offline |
| 14 | Printer reconnect | service: heartbeat with the printer back requeues it |
| 15 | Device reconnect | service: the heartbeat makes its waiting jobs claimable |
| 16 | Remote approval once | service: accepted on another device (print once) |
| 17 | Remote approval always | same test (always allow) |
| 18 | Remote approval revoked | same test (revoke) |
| 19 | Default printer changed | service: re-routed to the new default; manual failover moves a waiting job and the old device does not print it |
| 20 | Several stores, one merchant | service: store isolation; routes: auth and store scope |
| 21 | Manual reprint | service: reprint (idempotent, same snapshot, no second auto job, permissions) |
| 22 | Partial ticket failure | runner: manager printed, kitchen rejected; service: retry needs duplicate acknowledgement |
| 23 | Ambiguous dispatch | runner: link lost / timeout; service: leases; db: ambiguous dispatch cannot be re-sent or cancelled |
| 24 | Manager KOT shows prices | tickets: manager ticket adds the bill figures; snapshot: money follows the merchant bill |
| 25 | Kitchen KOT has no money | tickets (text, HTML, bytes, 58/80 mm, unchanged when money changes, no money keys at any depth); escpos; snapshot; service end-to-end |
| 26 | 58 mm | tickets: widths; golden 32-column file |
| 27 | 80 mm | tickets: widths; golden 48-column file |
| 28 | Long customisation | tickets: long names wrap; golden (long item name and add-ons) |
| 29 | Large order | tickets: 200 items on both tickets |
| 30 | Long address | golden: long store address wraps. The KOT has never printed the customer's delivery address, so there is none to wrap |
| 31 | Unicode / local language | tickets: Bengali and Hindi kept in text and HTML; escpos: replaced and reported in text mode, drawn as an image with a rasterizer |

Concurrency: db (concurrent acceptances of one order → one job; of many orders → one each), service (6
concurrent claims → 1 winner), runner (two devices race → one prints).

## Previews

- **Text:** `renderTextBundle()`; golden files in `packages/kot-print/src/engine/fixtures/`.
- **HTML:** `renderTicketsHtml()` — what the system dialog and the browser print. Open it in a browser and use
  print preview to see the page at 58 / 80 mm.
- **ESC/POS bytes:** `renderEscPosBundle()`; tests decode and check the bytes (init once, ticket order, tear
  line, cut, QR, no line wider than the paper, ASCII only in text mode).
- **PDF:** the merchant app's system dialog path renders the HTML to a PDF file before printing.

## Breaking a guard on purpose

The key guards were each broken once on purpose to check that a test fails: approval before remote printing,
fencing of reports, refusing a silent re-dispatch, the duplicate-risk acknowledgement, the reconciler's
"automatic printing was off" rule, the raw-timestamp parameter fix, the printer-error check before sending,
and the strength of late reports. In the final review the same was done for the order-state cancellation list,
the liveness gate in the trigger, the reconcile start time, the print window in claims and in the route
decision, and the store check in the manual Print KOT audit. In each case the relevant test failed, and the
code was restored byte-identical afterwards.
