# Hardware test record (template)

Copy this file once per printer and path (for example `records/2027-01-05-<model>-android-system-dialog.md`).
Use a test store and synthetic orders only. Leave a field "not tested" rather than guessing. A path counts as
**DEVICE VERIFIED** only with a completed record and photos.

## Setup

| Field | Value |
| --- | --- |
| Date, tester | |
| Printer manufacturer | |
| Exact printer model (as on the label) | |
| Firmware version (self-test page) | |
| Paper width (58 / 80 mm), print-head columns | |
| Cutter (full / partial / none) | |
| Connection (USB / Bluetooth Classic / BLE / Wi-Fi / LAN / system print service / browser) | |
| Driver or print-service app and version | |
| Host device model | |
| Host OS and version | |
| Merchant app version and build, or browser and version | |
| Chrome `--kiosk-printing` used (browser path) | yes / no |
| Store id (test store) | |

## Results

| # | Check | Job id | Result (pass / fail / not tested) | Notes |
| --- | --- | --- | --- | --- |
| 1 | Test print | | | |
| 2 | Manager KOT: complete, amounts correct | | | |
| 3 | Kitchen KOT: no amounts, no payment, no phone, no OTP / QR | | | |
| 4 | Manager printed before Kitchen, tear / cut between and after | | | |
| 5 | Duplicate check: one automatic KOT per acceptance (double tap, two devices, reconnect) | | | |
| 6 | Reprint marked REPRINT; double tap gives one reprint | | | |
| 7 | Cut / feed after the Kitchen KOT | | | |
| 8 | 58 / 80 mm layout: nothing cut off, long names wrap | | | |
| 9 | 30+ items print completely | | | |
| 10 | Bengali / Hindi text (Unicode) | | | |
| 11 | Pickup QR scans | | | |
| 12 | Status shown in the app / website matches the paper ("Sent — not confirmed", "Printer confirmed", "Unknown") | | | |
| 13 | Printer off / paper out / cover open before printing: KOT waits, nothing lost | | | |
| 14 | Printer off during printing: "Partly printed" or "Unknown"; "Print again" warns about duplicates | | | |
| 15 | App in background / page closed: nothing prints; waiting KOTs print on return (within 30 min) | | | |

## Photos

Attach: printer label (model), self-test page (firmware), Manager KOT, Kitchen KOT, reprint, any failure.

## Outcome

Overall: DEVICE VERIFIED / NOT VERIFIED (with the failing checks listed). Hardware checklist rows covered
(H1–H13): 
