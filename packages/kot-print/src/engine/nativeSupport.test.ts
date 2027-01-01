import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PRINTER_PROFILE_PRESETS,
  base64ToBytes,
  bytesToBase64,
  cellDots,
  confirmFromStatus,
  defaultPrinterProfile,
  escPosStatusToPrinterStatus,
  isAllowedPrinterHost,
  isAllowedPrinterPort,
  isEscPosStatusByte,
  mapTransportErrorCode,
  normalisePrinterProfile,
  parseEscPosStatus,
  parseUsbPrinterPortStatus,
  profileToEscPosCaps,
} from "./nativeSupport";
import { encodeTicketEscPos } from "./escpos";
import type { KotTicketDocument } from "./document";

// Healthy replies: fixed bits only (0x12) for DLE EOT 1, 2 and 4.
const OK = 0x12;

test("ESC/POS status: fixed bits identify a status byte", () => {
  assert.equal(isEscPosStatusByte(0x12), true);
  assert.equal(isEscPosStatusByte(0x16), true, "drawer bit does not matter");
  assert.equal(isEscPosStatusByte(0x00), false);
  assert.equal(isEscPosStatusByte(0x13), false, "bit 0 must be 0");
  assert.equal(isEscPosStatusByte(0x92), false, "bit 7 must be 0");
  assert.equal(isEscPosStatusByte(0x41), false, "an ASCII letter is not a status");
  assert.equal(isEscPosStatusByte(-1), false);
  assert.equal(isEscPosStatusByte(256), false);
});

test("ESC/POS status: healthy, paper out, cover open, error, offline, near end", () => {
  const healthy = parseEscPosStatus([OK, OK, OK]);
  assert.deepEqual(healthy, { answered: true, invalidReplies: 0, offline: false, coverOpen: false, paperOut: false, paperNearEnd: false, error: false });
  assert.equal(confirmFromStatus(healthy), true);
  assert.deepEqual(escPosStatusToPrinterStatus(healthy), { state: "CONNECTED" });

  const paperOutBy2 = parseEscPosStatus([OK | 0x08, OK | 0x20, OK]);
  assert.equal(paperOutBy2.paperOut, true);
  assert.equal(confirmFromStatus(paperOutBy2), false);
  assert.equal(escPosStatusToPrinterStatus(paperOutBy2).paperOut, true);

  const paperOutBy4 = parseEscPosStatus([OK, OK, OK | 0x60]);
  assert.equal(paperOutBy4.paperOut, true, "roll sensor bits 5+6");
  assert.equal(confirmFromStatus(paperOutBy4), false);

  const cover = parseEscPosStatus([OK | 0x08, OK | 0x04, OK]);
  assert.equal(cover.coverOpen, true);
  assert.equal(escPosStatusToPrinterStatus(cover).coverOpen, true);
  assert.equal(confirmFromStatus(cover), false);

  const err = parseEscPosStatus([OK | 0x08, OK | 0x40, OK]);
  assert.equal(err.error, true);
  assert.equal(escPosStatusToPrinterStatus(err).state, "ERROR");
  assert.equal(confirmFromStatus(err), false);

  const offlineOnly = parseEscPosStatus([OK | 0x08, OK, OK]);
  assert.equal(escPosStatusToPrinterStatus(offlineOnly).state, "ERROR");
  assert.equal(confirmFromStatus(offlineOnly), false);

  const near = parseEscPosStatus([OK, OK, OK | 0x0c]);
  assert.equal(near.paperNearEnd, true);
  assert.equal(near.paperOut, false);
  assert.equal(escPosStatusToPrinterStatus(near).state, "CONNECTED");
  assert.match(escPosStatusToPrinterStatus(near).detail ?? "", /low/);
  assert.equal(confirmFromStatus(near), true, "low paper still printed");
});

test("ESC/POS status: no reply or a partial reply is never confirmation", () => {
  const none = parseEscPosStatus([-1, -1, -1]);
  assert.equal(none.answered, false);
  assert.equal(confirmFromStatus(none), null);
  assert.equal(confirmFromStatus(null), null);
  assert.equal(escPosStatusToPrinterStatus(none).state, "CONNECTED", "link is up; status unknown");
  assert.match(escPosStatusToPrinterStatus(none).detail ?? "", /does not report/);

  assert.equal(confirmFromStatus(parseEscPosStatus([OK, -1, -1])), null, "DLE EOT 2 is needed for cover/error");
  assert.equal(confirmFromStatus(parseEscPosStatus([OK])), null, "missing entries are no reply");

  const garbage = parseEscPosStatus([0x41, 0x42, -1]);
  assert.equal(garbage.answered, false);
  assert.equal(garbage.invalidReplies, 2);
  assert.equal(confirmFromStatus(garbage), null);
});

test("profiles: defaults, presets and caps", () => {
  assert.deepEqual(profileToEscPosCaps(defaultPrinterProfile(58)), { columns: 32, dotsPerLine: 384, qr: "raster", cut: "none", bigText: true, density: 0, densityCommand: "GS_K", feedLines: null });
  assert.deepEqual(profileToEscPosCaps(defaultPrinterProfile(80)), { columns: 48, dotsPerLine: 576, qr: "raster", cut: "partial", bigText: true, density: 0, densityCommand: "GS_K", feedLines: null });
  assert.equal(cellDots(defaultPrinterProfile(58)), 12);
  assert.equal(cellDots(defaultPrinterProfile(80)), 12);
  for (const p of PRINTER_PROFILE_PRESETS) {
    assert.deepEqual(normalisePrinterProfile(p.profile, p.profile.paperWidthMm), p.profile, `preset ${p.id} is already normal`);
  }
});

test("profiles: unsafe or foreign values fall back to the paper width's defaults", () => {
  const d58 = defaultPrinterProfile(58);
  assert.deepEqual(normalisePrinterProfile(null, 58), d58);
  assert.deepEqual(normalisePrinterProfile("x", 58), d58);
  assert.deepEqual(normalisePrinterProfile({ ...defaultPrinterProfile(80) }, 58), d58, "an 80 mm profile on a 58 mm printer is ignored");
  const p = normalisePrinterProfile(
    { columns: 500, dotsPerLine: 390, cut: "guillotine", qr: "pdf417", bigText: "yes", unicodeRaster: 1, chunkSize: 5, chunkDelayMs: 10_000, keepConnected: "true", density: 9, densityCommand: "DROP", feedLines: 99 },
    58,
  );
  assert.deepEqual(p, d58);
  const ok = normalisePrinterProfile({ columns: 42, dotsPerLine: 512, cut: "full", qr: "native", bigText: false, unicodeRaster: false, chunkSize: 256, chunkDelayMs: 5, keepConnected: true, density: 2, densityCommand: "ESC_7", feedLines: 0 }, 80);
  assert.deepEqual(ok, { paperWidthMm: 80, columns: 42, dotsPerLine: 512, cut: "full", qr: "native", bigText: false, unicodeRaster: false, chunkSize: 256, chunkDelayMs: 5, keepConnected: true, density: 2, densityCommand: "ESC_7", feedLines: 0 });
});

test("profile caps drive the encoder: no cutter means no cut command, 42 columns wrap at 42", () => {
  const doc: KotTicketDocument = { kind: "KITCHEN", blocks: [{ t: "text", text: "AAAA ".repeat(20) }] };
  const caps = profileToEscPosCaps(normalisePrinterProfile({ columns: 42, dotsPerLine: 512 }, 80));
  const r = encodeTicketEscPos(doc, { caps });
  const text = Buffer.from(r.bytes).toString("latin1");
  const lines = text.split("\n").filter((l) => l.includes("A"));
  assert.ok(lines.length >= 2, "wrapped");
  assert.ok(lines.every((l) => l.trimEnd().length <= 42), "no line longer than 42 columns");
  assert.ok(lines.some((l) => l.trimEnd().length > 32), "uses the 42-column width, not the 32-column default");
});

test("network targets: private IPv4 literal and raw-print port only", () => {
  for (const ok of ["192.168.1.50", "10.0.0.9", "172.16.0.2", "172.31.255.254", "169.254.10.20", " 192.168.0.100 "]) {
    assert.equal(isAllowedPrinterHost(ok), true, ok);
  }
  for (const bad of [
    "8.8.8.8",
    "127.0.0.1",
    "0.0.0.0",
    "255.255.255.255",
    "224.0.0.1",
    "172.32.0.1",
    "172.15.0.1",
    "192.169.1.1",
    "192.168.1.0",
    "192.168.1.255",
    "192.168.01.5",
    "192.168.1",
    "192.168.1.5.6",
    "192.168.1.256",
    "printer.local",
    "http://192.168.1.5",
    "192.168.1.5:9100",
    "",
    null,
    42,
  ]) {
    assert.equal(isAllowedPrinterHost(bad), false, String(bad));
  }
  assert.equal(isAllowedPrinterPort(9100), true);
  assert.equal(isAllowedPrinterPort(1024), true);
  assert.equal(isAllowedPrinterPort(65535), true);
  for (const bad of [0, 22, 80, 443, 515, 631, 1023, 65536, 9100.5, "9100", NaN]) assert.equal(isAllowedPrinterPort(bad), false, String(bad));
});

test("transport error codes map onto the engine's codes; unknown stays UNKNOWN", () => {
  assert.equal(mapTransportErrorCode("NOT_PAIRED"), "PAIRING_FAILED");
  assert.equal(mapTransportErrorCode("INVALID_TARGET"), "CONNECT_FAILED");
  assert.equal(mapTransportErrorCode("INVALID_DATA"), "WRITE_FAILED");
  assert.equal(mapTransportErrorCode("WRITE_TIMEOUT"), "WRITE_TIMEOUT");
  assert.equal(mapTransportErrorCode("BLUETOOTH_OFF"), "BLUETOOTH_OFF");
  assert.equal(mapTransportErrorCode("SCAN_FAILED"), "UNKNOWN");
  assert.equal(mapTransportErrorCode(undefined), "UNKNOWN");
  assert.equal(mapTransportErrorCode("__proto__"), "UNKNOWN");
});

test("base64 round-trips every length and refuses malformed input", () => {
  for (let n = 0; n < 40; n++) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff);
    const b64 = bytesToBase64(bytes);
    assert.equal(b64, Buffer.from(bytes).toString("base64"), `encode length ${n}`);
    assert.deepEqual(base64ToBytes(b64), bytes, `decode length ${n}`);
  }
  const big = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 7) & 0xff);
  assert.deepEqual(base64ToBytes(bytesToBase64(big)), big);
  for (const bad of ["abc", "ab=c", "a===", "ab c", "ab\nc", "@@@@"]) assert.equal(base64ToBytes(bad), null, JSON.stringify(bad));
  assert.deepEqual(base64ToBytes(""), new Uint8Array(0));
});

test("USB printer-class port status: ready, paper empty, error, offline, no reply", () => {
  const ready = parseUsbPrinterPortStatus(0x18);
  assert.equal(ready.answered, true);
  assert.equal(confirmFromStatus(ready), true);
  assert.equal(escPosStatusToPrinterStatus(ready).state, "CONNECTED");

  const paper = parseUsbPrinterPortStatus(0x30);
  assert.equal(paper.paperOut, true);
  assert.equal(confirmFromStatus(paper), false);
  assert.equal(escPosStatusToPrinterStatus(paper).paperOut, true);

  const err = parseUsbPrinterPortStatus(0x10);
  assert.equal(err.error, true);
  assert.equal(confirmFromStatus(err), false);

  const offline = parseUsbPrinterPortStatus(0x08);
  assert.equal(offline.offline, true);
  assert.equal(confirmFromStatus(offline), false);

  for (const none of [null, undefined, -1, 256, 1.5]) {
    assert.equal(parseUsbPrinterPortStatus(none as number).answered, false);
    assert.equal(confirmFromStatus(parseUsbPrinterPortStatus(none as number)), null);
  }
});
