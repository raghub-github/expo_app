# Printer compatibility

No physical printer has been tested. Every row below is either built against the common adapter
contract and tested with the simulated printer, or not built yet. Nothing is DEVICE VERIFIED.

## Matrix

| Platform | Transport | Status | Notes |
| --- | --- | --- | --- |
| Any | Simulated ESC/POS printer | IMPLEMENTED, TESTED | Records every byte; can fail in every way listed in [TESTING_WITHOUT_HARDWARE.md](TESTING_WITHOUT_HARDWARE.md). In the merchant app it prints nothing and shows a text preview |
| Android | System print dialog (Android print service) | IMPLEMENTED, NOT VERIFIED | Uses the OS print dialog with the store's KOT HTML. Works only with printers that have an Android print-service plugin. Each KOT needs a tap in the dialog. Reported as "sent, not confirmed" |
| Android | Bluetooth Classic (SPP) ESC/POS | NOT IMPLEMENTED | Most common for cheap 58 / 80 mm printers. Needs a native module (RFCOMM socket), runtime `BLUETOOTH_CONNECT` / `BLUETOOTH_SCAN` permissions on Android 12+, and a new app build |
| Android | Bluetooth Low Energy ESC/POS | NOT IMPLEMENTED | Vendor-specific GATT service / characteristic UUIDs and MTU-sized writes. Only for printers whose BLE profile is documented |
| Android | USB OTG ESC/POS | NOT IMPLEMENTED | Native USB host module, per-device permission prompt, bulk OUT endpoint |
| Android | Wi-Fi / LAN ESC/POS (raw TCP, usually port 9100) | NOT IMPLEMENTED | Native TCP socket module. Printer needs a fixed IP on the same network |
| iOS | System print dialog (AirPrint) | IMPLEMENTED, NOT VERIFIED | Same code path as Android. Only AirPrint printers; most thermal receipt printers are not AirPrint |
| iOS | Wi-Fi / LAN ESC/POS (raw TCP) | NOT IMPLEMENTED — planned v1 path for iOS | iOS allows raw TCP sockets; needs a native module and the local-network permission prompt |
| iOS | Bluetooth Classic serial (SPP) | NOT SUPPORTED | iOS exposes Bluetooth Classic accessories only through the External Accessory framework to MFi-certified accessories whose protocol string the app declares. Generic SPP printers cannot be used |
| iOS | BLE ESC/POS | NOT IMPLEMENTED | Possible only for printers that publish a BLE write characteristic; must be verified model by model |
| iOS | USB / Lightning | NOT SUPPORTED | No general USB printer access for apps |
| Web (Partner Site) | Browser print dialog | IMPLEMENTED, NOT VERIFIED | The page renders both tickets and calls `print()` on a hidden frame. Needs the page open in a visible tab. With Chrome started with `--kiosk-printing` the dialog is skipped and the computer's default printer is used |
| Web | WebUSB / Web Serial / Web Bluetooth | NOT IMPLEMENTED | Chromium desktop only, need a user gesture to pick a device, and are blocked or limited elsewhere. Not relied on |
| Web | Local print agent on the shop computer | NOT IMPLEMENTED (contract only) | The `LOCAL_AGENT` connection type exists. A future agent must authenticate every request (no open localhost print endpoint) and act as a normal registered device |
| Web | A printer paired with a phone | NOT POSSIBLE | A browser cannot reach a Bluetooth printer paired with another device. Use the merchant app on that phone as the host device; the website then routes jobs to it |

## ESC/POS: what the encoder assumes

"ESC/POS compatible" printers differ. The encoder uses only the common core and gates every optional feature
behind a capability, which the device reports (or the user sets) per printer:

| Command | Use | Gate |
| --- | --- | --- |
| `ESC @` | initialise, once at the start of a bundle | all |
| `ESC E n` | bold | all common models |
| `GS ! n` | double size (KOT number) | `bigText` |
| `ESC a n` | centring images | most |
| `ESC d n` | feed lines | most |
| `GS V m` | cut | `cut`: `none` (feed only), `partial`, `full` |
| `GS ( k` | native QR | `qr: "native"`; default is raster because many cheap printers lack it |
| `GS v 0` | raster image (QR, optional rasterised text), in bands of at most 255 rows | `qr: "raster"` / rasterizer |

Defaults: 58 mm = 32 columns, 384 dots, no cut; 80 mm = 48 columns, 576 dots, partial cut. Some 80 mm heads
have 42 columns / 512 dots: that must be set per printer once real models are tested.

Status: the runner asks the printer for its status before sending and, when the printer answers status
queries, after sending. Only a healthy status reply after the data produces PRINTER_ACKNOWLEDGED. Printers that
do not answer stay at "sent, not confirmed".

## Text and languages

ESC/POS text mode prints single-byte code pages. The encoder sends printable ASCII (identical in every code
page) and maps common punctuation to ASCII. Bengali, Hindi and other non-Latin text cannot be printed in text
mode on generic printers. Such text:

- is kept as-is in the snapshot, the HTML ticket (system dialog / browser) and the text preview;
- in ESC/POS output is replaced with `?` and reported as `unencodable` in the job's warnings, unless the
  platform supplies a text rasterizer, in which case the line is printed as an image.

No rasterizer ships yet. Printing Indian-language item names on paper over Bluetooth / network ESC/POS needs one
(PENDING: native module work and real-printer testing).

## Adding a transport

Implement `PrinterAdapter` (`packages/kot-print/src/engine/adapter.ts`) and follow its truthfulness rules:

- `write()` resolves only when the transport accepted every byte;
- on failure, throw `PrinterError` with `bytesWritten` = 0 (provably nothing sent), n, or -1 (unknown);
- `confirmAfterWrite()` returns true only on a real status reply from the printer, never from a timer.

Then run the runner tests against it with a fake transport before any hardware test.
