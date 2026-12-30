# Printing from the Partner Site (browser)

Status: IMPLEMENTED, built and typechecked. **NOT VERIFIED** with a real printer in any browser.

## What it does

On **Printers & KOT** (`/mx/printing`) a store member can:

- **Use this browser for printing**: registers this browser profile as a print device for the store (a random
  id kept in this browser's local storage).
- **Add this browser as a printer**: a printer of type `BROWSER` hosted by this browser, with the paper width
  chosen (58 / 80 mm). An owner or manager can make it the default printer.
- While the page is **open in a visible tab**, the agent polls every 5 s, claims jobs addressed to this browser,
  renders the Manager and Kitchen tickets as HTML in a hidden frame and opens the browser's print dialog for each.
  With Chrome or Edge started with `--kiosk-printing`, the dialog is skipped and the ticket goes to the
  computer's default printer.
- Test print, Manager / Kitchen ticket switches, remote-print authorisation ("Print once", "Always allow"),
  pending and problem jobs ("Needs attention"), "Print on default printer" (manual failover), reprint, and
  "Paper is fine" confirmation.

## What it reports (honest status)

| Situation | What the job says |
| --- | --- |
| Print dialog opened and the browser returned from it | **Sent — not confirmed** (TRANSPORT_WRITE_COMPLETED). The browser cannot see paper, power, jams or errors, so it never reports "Printer confirmed". A person confirms with "Paper is fine" |
| Rendering failed before the dialog | Not printed (FAILED), nothing was sent |
| Tab closed or browser crashed while printing | The next time the page opens in this browser, the local ledger reports Unknown — check the paper (OUTCOME_UNKNOWN) before anything else prints |
| Report lost to a network drop | Kept in the local ledger and re-sent first |
| Page closed with jobs queued | Jobs wait (Printer device is offline). They print when the page is opened again, if still inside the 30-minute automatic window; otherwise they wait for "Print now" |

The printer row says "print dialog — printer status not visible" instead of "connected": the heartbeat proves the
page is open, not that a printer is on.

## One tab only

Web Locks (`navigator.locks`) let only one tab of the same browser profile run the agent. Other tabs show
"Printing from another tab of this browser". Two different browsers or computers registered as two devices are
two separate print devices; routing sends each job to exactly one of them (the default printer's host).

## Limits (browser and OS)

- **The page must stay open and visible.** Browsers slow down or stop timers in hidden tabs, and the agent does
  nothing while the tab is hidden. Nothing prints with the page closed, the computer asleep or the browser
  minimised for long.
- **No access to printers paired with a phone.** A Bluetooth printer paired with a phone, or a USB printer on
  another computer, is not reachable from the browser. Set those up in the merchant app on that phone.
- **Direct USB (WebUSB) — Chrome / Edge only, NOT VERIFIED with a printer.** "Add a USB printer (no print
  dialog)" lets the browser send ESC/POS straight to a thermal printer on this computer, through the same job
  runner and dispatch gate as the phone (`lib/kot-print/webusb-printer.ts`). The user picks the printer once in the
  browser's chooser; the page then finds it again while it is plugged in. It works only where no OS driver holds
  the printer: fine on Android, ChromeOS and usually macOS; on Windows the printer needs the WinUSB driver (the
  normal Windows printer driver blocks it); on Linux the kernel printer driver can block it. Safari and Firefox have
  no WebUSB. When it cannot open the printer, the page says so — use the print dialog instead. Status comes from
  the USB printer-class port status (paper empty / error / online) when the printer's interface is a printer
  interface; otherwise "sent, not confirmed".
- **Web Bluetooth / Web Serial are not used.** Bluetooth printers are set up in the merchant app on a phone.
- **Silent printing needs a browser flag.** Without `--kiosk-printing` every KOT opens the print dialog and needs
  a click. Safari and Firefox have no equivalent.
- **Mobile browsers** open a print sheet per ticket; not suitable as an unattended KOT printer.
- **Layout and paper width** depend on the OS printer driver and its paper size settings (58 / 80 mm). Margins
  and scaling must be set to none / 100 % in the driver for a correct thermal layout.

## A local print agent (design, not built)

For a computer that should print without a browser tab, the safe design is a small desktop program that is
itself a registered print device:

- **Outbound only.** It polls the backend over HTTPS, like the merchant app. It opens **no** local HTTP port, so
  no web page or other program on the machine or network can send it jobs.
- **Pairing.** An owner or manager clicks "Add print computer" on the website, which shows a one-time pairing code
  (short-lived, single use). The program exchanges it for a **device token** bound to that store and device. The
  token is kept in the OS credential store, allows only the device endpoints (heartbeat, jobs for this device,
  claim, report), and is revoked by the existing "Remove" on the device.
- **Printing.** Raw ESC/POS to a network printer (TCP 9100) or a USB printer, or the OS spooler; the same job
  runner and ledger as the app, so outcomes follow the same truth rules.
- **Needs:** a device-token auth path in the backend (does not exist today), the pairing screen, code signing and
  an installer per OS. This is a separate project and needs the owner's approval.

If a browser page ever has to talk to a local program, use the browser's native-messaging mechanism through a
signed extension, never an unauthenticated `localhost` endpoint.
