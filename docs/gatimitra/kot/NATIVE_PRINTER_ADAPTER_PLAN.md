# Native printer adapters — plan and Android implementation

Status (2026-12-30):

| Transport | Code | Built into an app | Verified with a real printer |
| --- | --- | --- | --- |
| Android Bluetooth Classic (SPP) | **Implemented** | Merchant Android build (internal) | **No** — H5 |
| Android BLE | **Implemented** | Merchant Android build (internal) | **No** — H6 |
| Android USB OTG | **Implemented** | Merchant Android build (internal) | **No** — H7 |
| Android Wi-Fi / LAN (TCP 9100) | **Implemented** | Merchant Android build (internal) | **No** — H8 |
| Bengali / Hindi as raster images (Android text engine) | **Implemented** | Merchant Android build (internal) | **No** — H11 |
| Browser direct USB (WebUSB, Chrome / Edge) | **Implemented** | Partner Site | **No** — H1 (USB row) |
| iOS Bluetooth LE / Wi-Fi / ExternalAccessory | **Not implemented** | — | — |

"Implemented" means: the code exists, compiles (Java checked locally against Android API 35, React Native 0.81.5
and androidx.core; the EAS build is the final compile), the pure parts are unit-tested, and it is wired into the
engine's job runner. It does **not** mean a printer has printed from it. A transport counts as supported only after
a hardware record ([HARDWARE_TEST_RECORD_TEMPLATE.md](HARDWARE_TEST_RECORD_TEMPLATE.md)) exists for a named model.

## What was built (Android)

Native code: `apps/merchant_app/plugins/android-src/gmprinter/*.java`, injected by the config plugin
`apps/merchant_app/plugins/withGmPrinter.js` (copies the sources, registers `GmPrinterPackage` in
`MainApplication`, adds the Bluetooth permissions and optional `bluetooth`, `bluetooth_le` and `usb.host`
features). It is a plain React Native native module (`NativeModules.GmPrinter`) — the same pattern as the
customer app's `GmNativeCore` — not an Expo module, so no new npm dependency.

| Class | What it does |
| --- | --- |
| `ClassicTransport` | RFCOMM to the SPP UUID: secure socket, then insecure fallback within the timeout; needs a bonded device; chunked writes (512 B default) under a watchdog; reads for status |
| `BleTransport` | GATT over LE: MTU 247 request, service discovery, write characteristic chosen as user's choice → known printer services (18F0/2AF1, 49535343…, E7810A71…, FF00, FFF0, FFE0) → first writable custom one; notify (CCCD) for status replies; write-with-response flow control or paced write-without-response; chunk = MTU − 3 |
| `UsbTransport` | Printer-class (7) interface, else vendor-specific / CDC data with a bulk OUT endpoint; claims the interface; bulk transfers with a deadline; bulk IN for status where present; detach → `DISCONNECTED` |
| `TcpTransport` | Socket to an IPv4 literal on a private / link-local network only (10/8, 172.16/12, 192.168/16, 169.254/16) and port 9100 or 1024–65535; connect and write timeouts |
| `TextRaster` | Draws a line of any script with Android's text engine (monospace, cell-sized) into a 1-bit bitmap for `GS v 0` |
| `GmPrinterModule` | Bridge: environment, bonded list, Classic discovery and pairing, BLE scan and inspect, USB list and permission, connect / write / status (`DLE EOT 1, 2, 4`) / disconnect per connection id on a single-thread lane, link monitor (USB detach, ACL disconnect), synchronous `rasterizeText` |

Every native method resolves `{ ok: false, code, message, bytesWritten }` instead of rejecting.

JS side (`apps/merchant_app/lib/kotPrint/native/`): `gmPrinter.ts` (typed bridge; null on iOS / Expo Go / old
binaries), `localPrinters.ts` (connection details on the phone only; the server sees `gm1-<salted sha256>`; salt in
SecureStore), `nativeAdapter.ts` (`NativePrinterAdapter` implementing `PrinterAdapter`, per-printer lock, probe,
sample print), `permissions.ts`, `sampleTicket.ts`. Platform-neutral rules live in
`packages/kot-print/src/engine/nativeSupport.ts` (status decoding, profiles, address rules, error mapping, base64)
with tests.

Agent (`lib/kotPrint/printAgent.ts`): native printers hosted by the phone are probed (connect + status, no paper) at
most once a minute while unreachable and every 10 minutes while working; the heartbeat reports the last real
result, so waiting KOTs become claimable when the printer is back. A printer whose details are missing on the phone
is reported `ERROR` and its jobs are never claimed. The link closes after each job unless the profile keeps it open.

Known limits (by design or platform):
- Printing runs only while the app is open on screen (no foreground service — unchanged decision).
- USB access must be granted again after the printer is re-plugged (Android shows its dialog); no
  `USB_DEVICE_ATTACHED` intent filter yet.
- `PRINTER_ACKNOWLEDGED` means the printer answered `DLE EOT` with a healthy state after receiving the data —
  real-time status, not proof that every line came out. Printers that do not answer stay "sent, not confirmed".
- BLE printers vary; the screen shows the chosen data channel and lets the user pick another.
- iOS: no native transports (no compile path or device to test); iPhone users get the system print dialog.

The sections below are the original design, kept for the iOS work still to do.

## What stays the same

The job logic is done and tested against the simulated printer: claim → render Manager + Kitchen → DISPATCHING
gate → write → report, with the device ledger and the truthfulness rules. A native adapter only has to implement
the existing `PrinterAdapter` interface (`packages/kot-print/src/engine/adapter.ts`):

| Method | Native responsibility |
| --- | --- |
| `discover()` | List reachable printers. Return a **device-local key** (salted hash of the address), never the raw MAC / IP to the server |
| `pair?()` | Only where the app pairs (BLE). Android Bluetooth Classic pairs in system settings |
| `connect()` / `disconnect()` | Open / close the link with a timeout; map OS errors to `PrinterError` codes |
| `write(bytes)` | Resolve only when the transport accepted every byte; on failure report `bytesWritten` (0 / n / -1) |
| `status()` | ESC/POS real-time status where the link is two-way (`DLE EOT n`); otherwise `UNKNOWN` |
| `confirmAfterWrite()` | `true` only on a healthy status reply after the data; `null` when the printer cannot be asked |
| `capabilities()` | Paper width, columns, cutter, QR mode, whether status queries work |

The JS side gets an adapter registry keyed by `connectionType`; the agent already skips printers whose transport
is not available on the device.

## Module shape

One local Expo module in the merchant app (Expo Modules API: Kotlin on Android, Swift on iOS), for example
`apps/merchant_app/modules/gm-printer`, with a config plugin for permissions and `Info.plist` keys. Its JS
wrapper implements `PrinterAdapter` per transport. Native code holds the sockets; every call has a timeout and
returns typed errors. Bytes are passed as base64 to keep the bridge simple.

Build requirement: the native code compiles only in an EAS / Gradle / Xcode build (the local machine has no
Android SDK). Plan for a development-client build to test, then a release build. A JS-only change cannot add any
of these transports.

## Per transport

| | Android Bluetooth Classic (SPP) | Android BLE | Android USB OTG | Android Wi-Fi / LAN | iOS BLE | iOS Wi-Fi / LAN | iOS ExternalAccessory |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **API** | `BluetoothSocket` RFCOMM, SPP UUID `00001101-0000-1000-8000-00805F9B34FB` | `BluetoothGatt`, vendor write characteristic | `UsbManager`, bulk OUT (and IN for status) endpoint | TCP socket to port 9100 (raw / JetDirect) | CoreBluetooth, vendor write characteristic | `Network.framework` TCP 9100 | `ExternalAccessory` session |
| **Printers** | Most 58 / 80 mm portable and counter thermal printers | Some portable printers; vendor-specific services | Counter printers with USB-B; needs an OTG adapter | Counter printers with Ethernet / Wi-Fi | BLE printers only (classic SPP is not available to iOS apps) | Network printers | Only MFi-certified printers; needs the vendor's protocol string |
| **Permissions** | `BLUETOOTH_CONNECT` (Android 12+), `BLUETOOTH` / `BLUETOOTH_ADMIN` (≤ 11) | `BLUETOOTH_SCAN` + `BLUETOOTH_CONNECT` (12+); location for scanning on ≤ 11 | USB permission dialog per device (intent filter optional) | `INTERNET`; none at runtime | `NSBluetoothAlwaysUsageDescription` | `NSLocalNetworkUsageDescription`; Bonjour service names if discovering | `UISupportedExternalAccessoryProtocols`; Apple MFi approval for App Store release |
| **Discover** | Bonded devices list (pair in system settings) | Scan with a service filter | Attached devices with printer class / known vendor ids | Manual IP entry first; optional mDNS / subnet probe later | Scan with a service filter | Manual IP entry; optional Bonjour | Connected accessories list |
| **Connect / reconnect** | Connect per job or keep one socket; reconnect on `IOException`; one job at a time | Negotiate MTU, chunk writes, honour write-with-response flow control | Claim interface; re-request permission after replug | Connect per job with a short timeout; keep-alive optional | As BLE Android; handle background disconnects | Per job | Open session per job |
| **Status / paper** | Two-way: `DLE EOT 1..4` replies on most printers | Only if a notify / read characteristic exists | Bulk IN replies where supported | Two-way on port 9100 for most printers | As BLE Android | Two-way | Vendor-specific |
| **Acknowledgement** | Possible (`confirmAfterWrite` via status reply) | Rarely | Possible | Possible | Rarely | Possible | Vendor-specific |
| **Cutter** | `GS V` full / partial when the printer has one | Same | Same | Same | Same | Same | Same |
| **Encoding** | Today the encoder sends printable ASCII and replaces anything else (Bengali, Hindi, emoji) with "?", reporting it as unencodable. Full Unicode needs the adapter to send a raster image of the text (to build) | Same | Same | Same | Same | Same | Same |
| **Security** | Pairing done by the OS; app stores only a hashed local key | Pairing / bonding where required; no PIN stored | USB is physical access | Local network only; validate IP is private; no credentials | As BLE Android | Local network permission prompt | MFi |

## Order of work (proposal)

1. Android Wi-Fi / LAN (simplest, two-way status, no runtime permission).
2. Android Bluetooth Classic SPP (most common in small kitchens).
3. Android USB OTG.
4. iOS Wi-Fi / LAN.
5. BLE (both platforms), per printer model.
6. iOS ExternalAccessory only if a store uses an MFi printer.

Each step: implement → unit-test byte framing and error mapping (no hardware) → dev-client build → the hardware
checklist ([PHYSICAL_PRINTER_TEST_CHECKLIST.md](PHYSICAL_PRINTER_TEST_CHECKLIST.md)) on the named printer model,
recorded with [HARDWARE_TEST_RECORD_TEMPLATE.md](HARDWARE_TEST_RECORD_TEMPLATE.md). A transport is listed as
supported only after that record exists.

## Background printing

Not planned in these adapters. Android could keep printing with a foreground service (persistent notification,
`FOREGROUND_SERVICE_CONNECTED_DEVICE` type on Android 14+), woken by a push message; iOS cannot keep a printer
link open in the background for this use. Either would be a separate decision and design. Until then, KOTs print
only while the app is open on screen, and the app says so.
