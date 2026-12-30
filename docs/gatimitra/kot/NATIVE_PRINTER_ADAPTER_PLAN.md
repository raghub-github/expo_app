# Native printer adapters — plan

Status: **NOT IMPLEMENTED.** Design only. Every adapter below needs native code, a new merchant-app build and a
real printer to verify, so this work goes in its own pull request, built and tested separately from the engine.
No app build includes it yet.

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
