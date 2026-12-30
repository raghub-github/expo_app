# Printer compatibility

No physical printer has been tested. Every row below is either built against the common adapter
contract (unit-tested, and compiled into an internal app build where native code is involved), or not built
yet. Nothing is DEVICE VERIFIED. "IMPLEMENTED, NOT VERIFIED" means exactly that: no paper has come out of it yet.

## Matrix

| Platform | Transport | Status | Notes |
| --- | --- | --- | --- |
| Any | Simulated ESC/POS printer | IMPLEMENTED, TESTED | Records every byte; can fail in every way listed in [TESTING_WITHOUT_HARDWARE.md](TESTING_WITHOUT_HARDWARE.md). In the merchant app it prints nothing and shows a text preview |
| Android | System print dialog (Android print service) | IMPLEMENTED, NOT VERIFIED | Uses the OS print dialog with the store's KOT HTML. Works only with printers that have an Android print-service plugin. Each KOT needs a tap in the dialog. Reported as "sent, not confirmed" |
| Android | Bluetooth Classic (SPP) ESC/POS | IMPLEMENTED, NOT VERIFIED | RFCOMM (secure, then insecure fallback); pair from the app or Android settings; `BLUETOOTH_CONNECT` / `BLUETOOTH_SCAN` on Android 12+, location for searching on 11 and older. Status via `DLE EOT` where the printer answers |
| Android | Bluetooth Low Energy ESC/POS | IMPLEMENTED, NOT VERIFIED | Known printer services first (18F0, 4953…, E781…, FF00, FFF0, FFE0), else a writable custom characteristic the user can change; MTU-sized chunks; status only with a notify characteristic |
| Android | USB OTG ESC/POS | IMPLEMENTED, NOT VERIFIED | Printer-class or vendor bulk OUT endpoint; Android's permission dialog per plug-in; detach detected |
| Android | Wi-Fi / LAN ESC/POS (raw TCP, usually port 9100) | IMPLEMENTED, NOT VERIFIED | Private / link-local IPv4 literal only, port 9100 or 1024–65535; printer needs a fixed IP on the same network |
| iOS | System print dialog (AirPrint) | IMPLEMENTED, NOT VERIFIED | Same code path as Android. Only AirPrint printers; most thermal receipt printers are not AirPrint |
| iOS | Wi-Fi / LAN ESC/POS (raw TCP) | NOT IMPLEMENTED — planned v1 path for iOS | iOS allows raw TCP sockets; needs a native module and the local-network permission prompt |
| iOS | Bluetooth Classic serial (SPP) | NOT SUPPORTED | iOS exposes Bluetooth Classic accessories only through the External Accessory framework to MFi-certified accessories whose protocol string the app declares. Generic SPP printers cannot be used |
| iOS | BLE ESC/POS | NOT IMPLEMENTED | Possible only for printers that publish a BLE write characteristic; must be verified model by model |
| iOS | USB / Lightning | NOT SUPPORTED | No general USB printer access for apps |
| Web (Partner Site) | Browser print dialog | IMPLEMENTED, NOT VERIFIED | The page renders both tickets and calls `print()` on a hidden frame. Needs the page open in a visible tab. With Chrome started with `--kiosk-printing` the dialog is skipped and the computer's default printer is used |
| Web | WebUSB direct USB ESC/POS | IMPLEMENTED, NOT VERIFIED | Chrome / Edge on a secure page; the user picks the printer once. Works where no OS driver holds the printer (Android, ChromeOS, macOS); Windows needs the WinUSB driver; Linux's printer driver can block it. Status from the USB printer-class port status. Safari / Firefox: not available |
| Web | Web Serial / Web Bluetooth | NOT IMPLEMENTED | Not used: Bluetooth printers belong to the merchant app on a phone |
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

Rasterizers now ship (NOT VERIFIED on paper): the merchant Android app draws such lines with Android's text
engine (`TextRaster.java`, monospace, sized to the profile's character cell), and the Partner Site's direct USB
printing draws them on a canvas with the computer's fonts. Each printer profile has an "Indian languages" switch
(on by default); off sends `?` as before. "Print sample" in the printer settings prints English, Bengali, Hindi,
the ₹ sign and a QR code for checking (H11).

## Adding a transport

Implement `PrinterAdapter` (`packages/kot-print/src/engine/adapter.ts`) and follow its truthfulness rules:

- `write()` resolves only when the transport accepted every byte;
- on failure, throw `PrinterError` with `bytesWritten` = 0 (provably nothing sent), n, or -1 (unknown);
- `confirmAfterWrite()` returns true only on a real status reply from the printer, never from a timer.

Then run the runner tests against it with a fake transport before any hardware test.
