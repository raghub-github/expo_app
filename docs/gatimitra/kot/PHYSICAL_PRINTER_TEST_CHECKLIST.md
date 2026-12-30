# Physical printer test checklist

Nothing in this checklist has been done yet. Until a row is done on real hardware and recorded, its status is
**NOT VERIFIED**. Passing the simulated tests does not make the feature production-ready.

## Before you start

These need the owner's approval and are not done:

- [ ] Migration 0678 applied in production (or a staging database) and the engine turned on, following
      [ROLLOUT_RUNBOOK.md](ROLLOUT_RUNBOOK.md).
- [ ] Backend: `KOT_PRINT_ENGINE=on`.
- [ ] Partner Site: internal token and backend URL configured.
- [ ] A merchant app build that contains the printing section (for the phone tests).
- [ ] A test store with test orders only. Use synthetic customers; do not print real customers' data for
      testing.

What can be tested today, and what cannot:

| Path | Testable now? |
| --- | --- |
| Partner Site → browser print dialog → printer installed on the computer (USB / network thermal printer with an OS driver) | Yes |
| Merchant app (Android) → system print dialog → printer with an Android print-service plugin | Yes |
| Merchant app (iOS) → AirPrint printer | Yes, if an AirPrint printer is available (most thermal printers are not) |
| Merchant app → Bluetooth Classic / BLE / USB OTG / Wi-Fi ESC/POS directly | **No** — native adapters not built yet |

## Record for every test

Fill one [HARDWARE_TEST_RECORD_TEMPLATE.md](HARDWARE_TEST_RECORD_TEMPLATE.md) per printer and path: printer
make and exact model, paper width, connection, firmware, driver or print-service app, computer or phone model,
OS, browser or app version, job ids, Manager / Kitchen / duplicate results, cut and feed, Unicode, photos.

## A. Partner Site, computer with a thermal printer

1. [ ] Install the printer on the computer with its driver; print a test page from the OS.
2. [ ] Partner Site → Store settings → Operations → "Printers and automatic KOT printing".
3. [ ] "Use this browser for printing", choose the paper width, "Add this browser as a printer". It becomes the
       default printer if there was none.
4. [ ] "Test print" → the dialog opens → print. Expect a TEST ticket; the job shows "Sent — not confirmed".
5. [ ] Accept a test order **on this website**. Expect "Needs approval" (website acceptances count as remote).
       "Print once" → the dialog opens → Manager KOT then Kitchen KOT print, one after the other.
6. [ ] "Always allow" for this browser, accept another order → prints without asking.
7. [ ] Paper checks (section E) on both tickets.
8. [ ] "Paper is fine" → status Printed.
9. [ ] Optional: start Chrome with `--kiosk-printing` and the thermal printer as the OS default → KOTs print
       without the dialog.
10. [ ] Open the page in a second tab → only one tab prints ("Printing from another tab of this browser").
11. [ ] Close the tab while the dialog is open → reopen the page → the job shows "Unknown — check the paper",
        not reprinted by itself.

## B. Merchant app, Android system print dialog

1. [ ] Install the printer's Android print-service plugin; print something from another app first.
2. [ ] App → Profile → Printer settings → "Use this phone for printing" → "Add system print dialog".
3. [ ] Test print → the dialog → print. Expect "Sent — not confirmed".
4. [ ] Accept a test order on this phone (app in front) → the dialog opens within about 10 seconds → both
       tickets print.
5. [ ] Accept on a **second** phone → "Needs approval" on the first → "Print once" → prints on the first phone.
6. [ ] Cancel the dialog → the app shows the outcome it reported. Note what happened; the system dialog cannot
       tell a cancelled dialog from a printed one.
7. [ ] Put the app in the background → no printing (expected: foreground only). Bring it back → waiting KOTs
       print.
8. [ ] Turn the phone's network off while a KOT is waiting → turn it on → it prints once, not twice.

## C. Multi-device routing (any working path)

1. [ ] Printer on device B, order accepted on device A, no permission → approval prompt.
2. [ ] Revoke "Always allow" → the next order asks again.
3. [ ] Take device B offline (close the app or page) → "Printer device is offline". Bring it back → prints.
4. [ ] With B offline, make another printer the default and use "Print on default printer" on the waiting KOT
       → it prints on the new printer; when B comes back it does **not** print that KOT.
5. [ ] Reprint (both / kitchen only) → marked REPRINT on paper; a double tap gives one reprint.
6. [ ] Same store on Android and iOS (if available): only the default printer's device prints.

## D. Failures (on the printer)

1. [ ] Printer off before the order → the KOT waits ("Waiting for a printer" / printer marked error) and prints
       after the printer is back and "Print again" or the next heartbeat.
2. [ ] Paper out, cover open, jam (as far as the printer reports them) → nothing printed, KOT waits.
3. [ ] Printer switched off in the middle of printing → "Partly printed" or "Unknown — check the paper". "Print
       again" shows the duplicate warning and prints only what is missing after a partial print.
4. [ ] Note which of these the system dialog / browser path can detect at all (often none: the OS queues the
       job). Record what actually happened on paper.

## E. Paper checks (every ticket)

- [ ] Manager KOT: store name and address, KOT number, order id, CRN, times, order type, payment, customer name
      and phone, items with amounts, offers, item total, packaging, discount, taxes, TOTAL, pickup OTP and QR
      (delivery orders).
- [ ] Kitchen KOT: **no amount, no ₹ / Rs, no total, no payment, no phone, no pickup OTP / QR**. Items,
      variants, add-ons, cooking notes, order notes and cutlery instruction present.
- [ ] Manager KOT first, then a tear line, then the Kitchen KOT; cut (or feed) after the Kitchen KOT.
- [ ] 58 mm and 80 mm: nothing cut off at the right edge; long item names and notes wrap.
- [ ] A 30+ item order prints completely.
- [ ] Bengali and Hindi item names: readable (system dialog and browser use the OS fonts).
- [ ] The pickup QR scans with the rider flow.

## F. Automatic window, order state and authorisation (any working path)

1. [ ] Website-only store: with "Always allow" **off** for the printer device, the banner "Automatic KOTs need
       this printer allowed" shows; accept on the website → the KOT waits for approval. Tap "Always allow" in the
       banner → the next website acceptance prints without asking.
2. [ ] Close the printing page / app, accept an order, wait 31 minutes, reopen → the KOT shows "Not printed
       automatically (over 30 min old)" and does **not** print by itself; "Print now" prints it once.
3. [ ] Accept an order with the printer device offline, then mark the order Ready for pickup (or Out for
       delivery / Delivered / Cancelled) → the waiting KOT becomes Cancelled and never prints when the device
       returns.
4. [ ] Mark an order Ready for pickup **after** its KOT printed → the printed KOT keeps its status.
5. [ ] Remove a phone from printing while its app is open → it stops printing at once; its waiting KOTs wait for
       another printer.

## Hardware tests still pending (all NOT VERIFIED)

| # | Test | Blocked by |
| --- | --- | --- |
| H1 | Browser print to a USB / network thermal printer (Windows / macOS); WebUSB direct USB (Chrome / Edge) | Engine enabled for a pilot store; a printer + computer (WebUSB code shipped, unverified) |
| H2 | Chrome `--kiosk-printing` silent printing | Deployment approval |
| H3 | Android system print dialog with a thermal printer plugin | Deployment approval, app build |
| H4 | iOS AirPrint | Deployment approval, app build, an AirPrint printer |
| H5 | Android Bluetooth Classic ESC/POS (58 mm and 80 mm models) | Adapter built (internal APK); needs a printer and a tester |
| H6 | Android BLE ESC/POS | Adapter built (internal APK); needs a BLE printer |
| H7 | Android USB OTG ESC/POS | Adapter built (internal APK); needs a USB printer + OTG adapter |
| H8 | Wi-Fi / LAN ESC/POS from Android and iOS | Android adapter built (internal APK); iOS not built |
| H9 | Cutter / no-cutter behaviour, 42-column 80 mm heads | Profiles built (presets incl. 42 columns); real models |
| H10 | Printer status replies (PRINTER_ACKNOWLEDGED) on real models | DLE EOT decoding built and unit-tested; real models |
| H11 | Bengali / Hindi text on ESC/POS paper | Rasterizer built (Android text engine; browser canvas); "Print sample" prints both scripts |
| H12 | QR scan from thermal paper (raster and native) | Adapters built; scan a printed sample / KOT QR |
| H13 | Two phones + website in one store, end to end, under real network conditions | Deployment approval |
