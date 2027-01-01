# Multi-device print routing

How an automatic KOT reaches exactly one printer when a store uses several phones, tablets and browsers.

## Registries

- **Devices** (`store_print_devices`): one row per app install or browser profile per store. The id is the
  install's own device id. The merchant app uses the same id it already sends when accepting an order
  (`x-gm-device-id`), so "accepted on this device" and "this device hosts the printer" can be compared. A
  device sends a heartbeat (every 30 s while the app or page is open) with the state of the printers it hosts.
  It counts as **online** for 90 s after its last heartbeat.
- **Printers** (`store_printers`): each printer belongs to one host device. The device stores a device-local key
  for it (never a Bluetooth address, PIN or pairing secret). Several printers per device and per store are
  allowed.
- **Store settings** (`store_print_settings`): the **default printer**, and with migration 0683 a separate
  printer and number of copies for the merchant and the kitchen ticket.

## Which printer

1. **Chosen in the settings** (the ticket's own printer, otherwise the default): only that printer is used. While
   it is away its jobs wait for it.
2. **Nothing chosen:** the printer that is connected now and connected most recently. Printers that may print the
   order without asking, and direct printers before print dialogs, come first. A printer that worked before and
   comes back counts as newly connected. A simulated printer is never picked.
3. **Nothing connected:** the job waits (`NO_PRINTER_CONNECTED`) and prints when a printer connects.

The choice is made before a claim and never changes while a job is being printed. "Connected" means the host
device said so in its last heartbeat (90 s); a printer that was only paired once is not connected. When the two
tickets have the same printer there is one job with both tickets; with different printers there are two jobs,
each with its own claim, attempts and result.

## Routing rule

The sweep (every 5 s) routes each new job with one pure function, `decideRoute()`:

| Condition (checked in this order) | Job status | Reason |
| --- | --- | --- |
| No printer chosen and none connected | WAITING_FOR_PRINTER | NO_PRINTER_CONNECTED |
| Chosen printer removed, or its device revoked | WAITING_FOR_PRINTER | PRINTER_UNAVAILABLE |
| Automatic job past its print window: more than 30 minutes since it was created or a person last released it | WAITING_FOR_APPROVAL | AUTO_PRINT_WINDOW_PASSED |
| Automatic job, and the printer's device did not accept the order, has no "Always allow" grant and no one-time approval for this job | WAITING_FOR_APPROVAL | REMOTE_PRINT_NOT_ALLOWED |
| Printer's device offline (no heartbeat for 90 s) | WAITING_FOR_DEVICE | PRINTER_DEVICE_OFFLINE |
| Otherwise | CREATED (claimable by that device) | — |

Manual reprints and test prints were asked for by a person, so they skip the approval step and have no print
window.

**Authorised route (D3 / D4).** Orders accepted on the website or by backend auto-accept have no accepting
device, so they print without a person only when the default printer's device has "Always allow". While it does
not, both the merchant app and the website show "Automatic KOTs need this printer allowed" with an "Always allow
<device>" button for owners and managers. A store with no printer, or with a printer that is not allowed, keeps
its jobs pending and visible; nothing is lost and nothing prints unasked.

Once routed, a job stays with its printer. Waiting jobs move on by themselves only when their own cause goes
away: a printer is chosen or connects (for jobs that had none, or whose unchosen printer went away before
anything was sent), the printer's device comes back online, or an
owner/manager approves. They never move to a different printer by themselves. If the cause goes away only after
the job's 30-minute print window, the job asks a person ("Print now") instead of printing by itself.

### Remote printing (device A accepts, printer on device B)

```
Device A (accepts)          Backend                         Device B (hosts default printer)
     │  accept order  ───────►  trigger: job CREATED
     │                          sweep: B did not accept, B has no grant
     │                          → WAITING_FOR_APPROVAL
     │  owner/manager sees "Needs approval":
     │   • Print once   ───────►  approval recorded on this job (who, when) → CREATED
     │   • Always allow ───────►  grant for device B (audited, revocable)  → CREATED
     │   • Don't print  ───────►  CANCELLED_BEFORE_DISPATCH
     │                                                     ◄─── poll: job for my printer
     │                                                     ───► claim → print → report
```

- Acceptances from the Partner Site and backend auto-accept have no accepting device, so they always need a
  grant or approval unless the printer's device has "Always allow" (owner decision D4).
- Revoking a grant affects jobs routed afterwards. A job already routed to that device (waiting to be claimed,
  claimed or printing) is not pulled back.

## One executor per job

| Mechanism | What it guarantees |
| --- | --- |
| Claim (`POST device/jobs/:id/claim`) | Atomic `UPDATE … WHERE status IN (CREATED, WAITING_FOR_DEVICE) AND target device = caller`. One winner; others get `null` |
| Claim generation (fencing token) | Increases by exactly one per claim (enforced by the database). Every report carries it; a report from an older claim is refused (`STALE_CLAIM`) |
| Claim lease, 30 s | A claim that never starts printing returns to CREATED when the lease expires and can be claimed again. Nothing was sent, so this is safe |
| Dispatch gate | The device records "dispatching" in its own ledger, then asks the server for DISPATCHING. Only if the server accepts does it send any byte |
| Dispatch lease, 90 s (renewed per ticket) | A device that goes silent while printing makes the job OUTCOME_UNKNOWN. It is **never** handed to another device automatically, because paper may already have come out |
| Device ledger | Survives app restarts / page reloads. An interrupted dispatch is reported as OUTCOME_UNKNOWN or PARTIALLY_PRINTED before the device claims that job again |
| Idempotent reports | A repeated or late final report from the claim holder is accepted once; reports from anyone else are refused |

In the Partner Site, two tabs of the same browser share one device id and ledger, so a Web Lock lets only one
tab run the print loop at a time.

## Failover

Manual only (owner decision D5). When a printer or its device fails, its jobs wait for it. People see the
waiting count and can:

- bring the device or printer back (its jobs continue by themselves);
- choose another default printer: **new** KOTs go there;
- move a waiting KOT with **"Print now"** (a retry on the printer the store uses now for those tickets).
  The same job moves, so the old printer will not print it later. A retry counts as a person's approval for
  that printer;
- for FAILED / PARTIALLY_PRINTED / OUTCOME_UNKNOWN: "Print again" on the printer in use now (with a duplicate
  warning where paper may already exist), confirm the paper is fine, or reprint.

A reprint of a KOT that is still waiting makes a second copy (the waiting job still prints when its printer is
back); the apps warn about this and point to "Print now" instead.

Removing a printer or revoking a device sends its unsent jobs back to WAITING_FOR_PRINTER. Jobs already
dispatching are not touched.

## Scenarios

| Scenario | Result |
| --- | --- |
| One device, one printer, order accepted on it | Prints without asking |
| One device, two printers | The default printer prints; the other can be made default, test-printed or used for reprints |
| Accepted on A, printer on B, no grant | WAITING_FOR_APPROVAL until an owner/manager decides |
| Same store on Android and iOS | Two devices; only the default printer's host claims. The other device's app never prints automatic jobs |
| Same order accepted from the app and the website | One job (database uniqueness). Routed by the first acceptance |
| Two devices claim the same job | One wins; the other gets nothing |
| Host device offline | WAITING_FOR_DEVICE; prints when it is back |
| Host comes back after the job was routed | Its heartbeat moves its waiting jobs to CREATED |
| Default printer changed while jobs wait | New KOTs go to the new default. Waiting KOTs stay with their printer until a person uses "Print now" (tested: the old device does not print the moved job) |
| Store switching in the app | The agent follows the selected store: it heartbeats and polls only for that store. The phone must be registered, and its printer added, for each store it prints for |
| One merchant, several stores | Devices, printers, settings and jobs are per store; a device must register for each store separately |
| Device revoked while holding a claim | It cannot claim or report any more. Its unsent jobs wait for another printer; a job it was printing becomes OUTCOME_UNKNOWN when the dispatch lease expires |
