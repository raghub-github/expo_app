/** ESC/POS byte output for the ticket bundle. Byte-level checks only: no printer involved. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildKitchenTicket,
  defaultEscPosCapabilities,
  encodeTicketEscPos,
  parseKotSnapshot,
  qrBitmap,
  renderEscPosBundle,
  toKitchenTicketInput,
  type EscPosCapabilities,
  type MonoBitmap,
} from "../index";

const here = dirname(fileURLToPath(import.meta.url));
const snap = () => parseKotSnapshot(JSON.parse(readFileSync(join(here, "fixtures", "snapshot-v1.sample.json"), "utf8")));
const PRINTED_AT = "2026-12-29T14:05:12.000Z";

const indexOfSeq = (hay: Uint8Array, needle: number[], from = 0) => {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
};
const countSeq = (hay: Uint8Array, needle: number[]) => {
  let n = 0;
  for (let i = indexOfSeq(hay, needle); i >= 0; i = indexOfSeq(hay, needle, i + 1)) n++;
  return n;
};

const ESC_INIT = [0x1b, 0x40];
const RASTER = [0x1d, 0x76, 0x30, 0x00];
const NATIVE_QR_PRINT = [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30];
const PARTIAL_CUT = [0x1d, 0x56, 0x42, 0x00];
const FULL_CUT = [0x1d, 0x56, 0x41, 0x00];

test("bundle: init once, MANAGER then KITCHEN, tear line between, cut only at the end", () => {
  const caps = defaultEscPosCapabilities(80);
  const payloads = renderEscPosBundle(snap(), ["MANAGER", "KITCHEN"], { printedAt: PRINTED_AT, caps });
  assert.deepEqual(payloads.map((p) => p.ticket), ["MANAGER", "KITCHEN"]);
  const [m, k] = payloads as [(typeof payloads)[0], (typeof payloads)[0]];
  assert.equal(indexOfSeq(m.bytes, ESC_INIT), 0, "manager payload starts with ESC @");
  assert.equal(indexOfSeq(k.bytes, ESC_INIT), -1, "kitchen payload does not re-initialise");
  assert.ok(Buffer.from(m.bytes).toString("latin1").includes("TEAR HERE"));
  assert.equal(countSeq(m.bytes, PARTIAL_CUT), 0, "no cut between tickets by default");
  assert.equal(countSeq(k.bytes, PARTIAL_CUT), 1, "partial cut after the kitchen ticket");
  assert.deepEqual([...k.bytes.slice(-PARTIAL_CUT.length)], PARTIAL_CUT);
});

test("cut capability: none feeds instead; full cut; optional cut between tickets", () => {
  const base = defaultEscPosCapabilities(58);
  const none = renderEscPosBundle(snap(), ["MANAGER", "KITCHEN"], { printedAt: PRINTED_AT, caps: { ...base, cut: "none" } });
  for (const p of none) assert.equal(countSeq(p.bytes, [0x1d, 0x56]), 0);
  const full = renderEscPosBundle(snap(), ["MANAGER", "KITCHEN"], {
    printedAt: PRINTED_AT,
    caps: { ...base, cut: "full" },
    cutBetweenTickets: true,
  });
  assert.equal(countSeq(full[0]!.bytes, FULL_CUT), 1);
  assert.equal(countSeq(full[1]!.bytes, FULL_CUT), 1);
});

test("QR: raster by default, native GS ( k when supported, text fallback when not", () => {
  const caps80 = defaultEscPosCapabilities(80);
  const [raster] = renderEscPosBundle(snap(), ["MANAGER"], { printedAt: PRINTED_AT, caps: caps80 });
  assert.ok(indexOfSeq(raster!.bytes, RASTER) >= 0, "raster image present");
  assert.equal(indexOfSeq(raster!.bytes, NATIVE_QR_PRINT), -1);

  const [native] = renderEscPosBundle(snap(), ["MANAGER"], { printedAt: PRINTED_AT, caps: { ...caps80, qr: "native" } });
  assert.ok(indexOfSeq(native!.bytes, NATIVE_QR_PRINT) >= 0, "native QR print command present");
  const token = Array.from("gm-pickup-synthetic-token-0001").map((c) => c.charCodeAt(0));
  assert.ok(indexOfSeq(native!.bytes, token) >= 0, "token stored in the QR command");

  const [none] = renderEscPosBundle(snap(), ["MANAGER"], { printedAt: PRINTED_AT, caps: { ...caps80, qr: "none" } });
  assert.ok(none!.warnings.includes("QR_NOT_SUPPORTED_BY_PRINTER"));
  assert.ok(Buffer.from(none!.bytes).toString("latin1").includes("4821"), "OTP still printed");
});

test("raster QR fits the head width on 58 mm and 80 mm and is a square 1-bit image", () => {
  for (const [dots, moduleDots] of [[384, 5], [576, 6]] as const) {
    const img = qrBitmap("gm-pickup-synthetic-token-0001", moduleDots)!;
    assert.ok(img.width <= dots, `QR ${img.width} dots > head ${dots}`);
    assert.equal(img.width, img.height);
    assert.equal(img.data.length, Math.ceil(img.width / 8) * img.height);
    assert.ok(img.data.some((b) => b !== 0));
  }
});

test("kitchen ticket bytes carry only printable ASCII and control commands; no amount", () => {
  const caps = defaultEscPosCapabilities(58);
  const kitchen = renderEscPosBundle(snap(), ["KITCHEN"], { printedAt: PRINTED_AT, caps })[0]!;
  const text = Buffer.from(kitchen.bytes).toString("latin1");
  assert.doesNotMatch(text, /Rs |TOTAL|Discount|Payment|4821|PICKUP OTP/);
  assert.equal(indexOfSeq(kitchen.bytes, RASTER), -1, "no QR on the kitchen ticket");
});

test("no text line exceeds the column count (58 mm)", () => {
  const caps: EscPosCapabilities = { ...defaultEscPosCapabilities(58), bigText: false, qr: "none" };
  const doc = buildKitchenTicket(toKitchenTicketInput(snap()), { printedAt: PRINTED_AT });
  const bytes = encodeTicketEscPos(doc, { caps }).bytes;
  // Strip ESC E n / GS ! n / ESC d n / ESC @ commands, then split on LF.
  const clean: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if ((b === 0x1b || b === 0x1d) && i + 1 < bytes.length) {
      const c = bytes[i + 1]!;
      i += c === 0x40 ? 1 : 2;
      continue;
    }
    clean.push(b);
  }
  for (const line of Buffer.from(clean).toString("latin1").split("\n")) assert.ok(line.length <= caps.columns, line);
});

test("non-ASCII text: replaced and reported in text mode; drawn as an image when the platform rasterizes", () => {
  const doc = buildKitchenTicket(toKitchenTicketInput(snap()), { printedAt: PRINTED_AT });
  const caps = defaultEscPosCapabilities(80);
  const plain = encodeTicketEscPos(doc, { caps });
  assert.ok(plain.unencodable.length > 0);
  assert.ok(Buffer.from(plain.bytes).toString("latin1").includes("1 x ?"));

  const drawn: string[] = [];
  const fakeRaster = (text: string): MonoBitmap => {
    drawn.push(text);
    return { width: 64, height: 24, data: new Uint8Array(8 * 24).fill(0xaa) };
  };
  const rastered = encodeTicketEscPos(doc, { caps, rasterizer: fakeRaster });
  assert.deepEqual(rastered.unencodable, []);
  assert.ok(drawn.some((t) => t.includes("চিকেন")));
  assert.ok(drawn.some((t) => t.includes("पनीर")));
  assert.ok(countSeq(rastered.bytes, RASTER) >= 2);
});
