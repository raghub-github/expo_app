# Print job state machine

The allowed transitions are enforced by a database trigger (`kot_print_job_transition_ok` in migration 0678),
not only by the backend. Staying in the same status is always allowed (lease renewal, progress inside
DISPATCHING, routing details). Every change is written to the append-only `kot_print_job_events` with the actor
(USER, DEVICE or SYSTEM), the device and a reason.

## States

| Status | Meaning | Paper? |
| --- | --- | --- |
| CREATED | Routed to a printer whose device is online; waiting to be claimed | no |
| WAITING_FOR_PRINTER | No default printer, or it was removed / its device revoked / it reported a problem | no |
| WAITING_FOR_DEVICE | The printer's device is offline (no heartbeat for 90 s) | no |
| WAITING_FOR_APPROVAL | Automatic job for a printer on another device without permission | no |
| CLAIMED | One device holds a 30 s claim; it is rendering and connecting. Nothing sent | no |
| DISPATCHING | The server allowed this claim to send bytes; tickets are being written | maybe |
| TRANSPORT_WRITE_COMPLETED | Every byte was accepted by the transport (socket, Bluetooth stack, USB, print service). Not proof of paper: shown as "Sent — not confirmed" | probably |
| PRINTER_ACKNOWLEDGED | The printer itself reported a healthy state after receiving everything. Moves to COMPLETED | yes (printer says so) |
| PARTIALLY_PRINTED | Some tickets were written (recorded in `tickets_done`), then a failure | partly |
| FAILED | Provably nothing of the failed ticket was sent and no ticket was done; or the snapshot / render failed before sending | no |
| OUTCOME_UNKNOWN | Bytes may have reached the printer: link lost mid-write, timeout, device went silent during dispatch, or the printer reported an error after receiving the data | unknown |
| CANCELLED_BEFORE_DISPATCH | Cancelled by a person or because the order ended, before anything was sent. Terminal | no |
| COMPLETED | Every ticket is on paper: printer acknowledgement, or a person confirmed "Paper is fine". Terminal | yes |

## Transitions

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> WAITING_FOR_PRINTER
    CREATED --> WAITING_FOR_DEVICE
    CREATED --> WAITING_FOR_APPROVAL
    CREATED --> CLAIMED
    CREATED --> CANCELLED_BEFORE_DISPATCH
    WAITING_FOR_PRINTER --> CREATED
    WAITING_FOR_PRINTER --> WAITING_FOR_DEVICE
    WAITING_FOR_PRINTER --> WAITING_FOR_APPROVAL
    WAITING_FOR_PRINTER --> CANCELLED_BEFORE_DISPATCH
    WAITING_FOR_DEVICE --> CREATED
    WAITING_FOR_DEVICE --> WAITING_FOR_PRINTER
    WAITING_FOR_DEVICE --> WAITING_FOR_APPROVAL
    WAITING_FOR_DEVICE --> CLAIMED
    WAITING_FOR_DEVICE --> CANCELLED_BEFORE_DISPATCH
    WAITING_FOR_APPROVAL --> CREATED
    WAITING_FOR_APPROVAL --> WAITING_FOR_PRINTER
    WAITING_FOR_APPROVAL --> WAITING_FOR_DEVICE
    WAITING_FOR_APPROVAL --> CANCELLED_BEFORE_DISPATCH
    CLAIMED --> DISPATCHING
    CLAIMED --> CREATED : lease expired / released
    CLAIMED --> WAITING_FOR_PRINTER : printer unavailable
    CLAIMED --> WAITING_FOR_DEVICE
    CLAIMED --> FAILED : bad snapshot / render
    CLAIMED --> CANCELLED_BEFORE_DISPATCH
    DISPATCHING --> TRANSPORT_WRITE_COMPLETED
    DISPATCHING --> PRINTER_ACKNOWLEDGED
    DISPATCHING --> PARTIALLY_PRINTED
    DISPATCHING --> FAILED
    DISPATCHING --> OUTCOME_UNKNOWN
    TRANSPORT_WRITE_COMPLETED --> PRINTER_ACKNOWLEDGED
    TRANSPORT_WRITE_COMPLETED --> COMPLETED : person confirms
    PRINTER_ACKNOWLEDGED --> COMPLETED
    PARTIALLY_PRINTED --> CREATED : person retries
    PARTIALLY_PRINTED --> WAITING_FOR_PRINTER
    PARTIALLY_PRINTED --> WAITING_FOR_DEVICE
    PARTIALLY_PRINTED --> COMPLETED : person confirms
    FAILED --> CREATED : person retries
    FAILED --> WAITING_FOR_PRINTER
    FAILED --> WAITING_FOR_DEVICE
    FAILED --> COMPLETED : person confirms
    OUTCOME_UNKNOWN --> CREATED : person retries (duplicate warning)
    OUTCOME_UNKNOWN --> WAITING_FOR_PRINTER
    OUTCOME_UNKNOWN --> WAITING_FOR_DEVICE
    OUTCOME_UNKNOWN --> TRANSPORT_WRITE_COMPLETED : late report from the claim holder
    OUTCOME_UNKNOWN --> PRINTER_ACKNOWLEDGED : late report from the claim holder
    OUTCOME_UNKNOWN --> COMPLETED : person confirms
    CANCELLED_BEFORE_DISPATCH --> [*]
    COMPLETED --> [*]
```

Other rules enforced in the database:

- A claim (any status → CLAIMED) must advance the claim generation by exactly one, and needs the snapshot, a
  device and a lease. The generation never changes otherwise and never goes back.
- The snapshot cannot change once written.
- `tickets_done` only grows. COMPLETED requires every ticket in `tickets_done`.
- There is no transition from OUTCOME_UNKNOWN or DISPATCHING to CLAIMED, DISPATCHING or CANCELLED: an
  ambiguous print can never be re-sent or silently dropped by software.

## What produces each outcome (device side)

| Situation | Outcome |
| --- | --- |
| Printer not found / Bluetooth off / no permission / out of range / connect timeout / busy / offline / paper out / cover open / other error state, before sending | Released → WAITING_FOR_PRINTER (printer marked ERROR). Safe, nothing sent |
| Snapshot invalid or rendering failed | Released → FAILED |
| Another device holds the claim, or the claim expired | DISPATCHING refused; nothing written |
| Write rejected with 0 bytes, no ticket done | FAILED |
| Manager written, Kitchen fails (any way) | PARTIALLY_PRINTED (MANAGER done) |
| Link lost / timeout during the first ticket with bytes possibly sent | OUTCOME_UNKNOWN |
| All written, printer answers status healthy | PRINTER_ACKNOWLEDGED → COMPLETED |
| All written, printer does not answer status queries (or system dialog / browser) | TRANSPORT_WRITE_COMPLETED |
| All written, printer then reports an error (e.g. paper out) | OUTCOME_UNKNOWN |
| App killed / page closed during dispatch | Next start reports OUTCOME_UNKNOWN or PARTIALLY_PRINTED from the device ledger before claiming that job again |
| Device silent past the 90 s dispatch lease | Sweep: OUTCOME_UNKNOWN (reason DEVICE_SILENT_DURING_PRINT), never reassigned |
| Final report lost to a network drop | Kept in the device ledger and re-sent before anything else runs |
| Late final report after the sweep gave up | Recorded at the strength it would have had on time (reason LATE_DEVICE_REPORT); a report without full evidence only updates `tickets_done` |

## Retry, confirm, reprint

| Action | Allowed from | Effect |
| --- | --- | --- |
| Retry ("Print again") | FAILED, PARTIALLY_PRINTED, OUTCOME_UNKNOWN, WAITING_FOR_PRINTER, WAITING_FOR_DEVICE | Same job, same snapshot, back to routing, optionally to another printer of the store. Only the tickets not in `tickets_done` print. From PARTIALLY_PRINTED / OUTCOME_UNKNOWN the request must carry `acknowledgeDuplicateRisk: true` (the UI shows a duplicate warning first). A retry counts as approval for the printer it targets |
| Confirm ("Paper is fine") | TRANSPORT_WRITE_COMPLETED, PARTIALLY_PRINTED, FAILED, OUTCOME_UNKNOWN | COMPLETED; every ticket recorded; reason CONFIRMED_PRINTED_BY_STAFF |
| Cancel ("Don't print") | Before dispatch only | CANCELLED_BEFORE_DISPATCH. After dispatch: 409 `job_already_sent_to_printer` |
| Reprint | Any food order of the store | A new MANUAL_REPRINT job (both tickets or Kitchen only), marked REPRINT on paper, to the default (or chosen) printer. It reuses the automatic job's snapshot and links to that job when there is one; otherwise a snapshot is built from the order. Idempotent per client request id, so a double tap makes one job. Never creates or changes the automatic job |

Software never retries after DISPATCHING on its own.

## Attempts and history

- `kot_print_job_attempts`: one row per claim — device, printer, who initiated it, tickets requested, tickets
  written, transport state, error code and message, timestamps.
- `kot_print_job_events`: every status change — from, to, claim generation, actor, device, reason, time.
- The job list shows printer, device, kind, status, tickets done and times. It carries no customer contact
  data. The events of one job are available to the store (`GET jobs/:id/events`).

## Sweep (backend, every 5 s, under a distributed lock)

1. Repair: an accepted food order from the last 30 minutes without an automatic job gets one (same idempotency
   key as the trigger), unless the store's automatic printing was switched on only after the acceptance.
2. Cancel unsent automatic jobs whose order is CANCELLED, DELIVERED or RTO.
3. Leases: expired CLAIMED → CREATED; expired DISPATCHING → OUTCOME_UNKNOWN.
4. Route jobs that are not claimable yet (bounded per tick).
