/**
 * Ticket content: the KITCHEN ticket carries no money in any output (text, ESC/POS bytes, HTML),
 * proven independently of the manager ticket; the MANAGER ticket keeps the KOT layout and adds
 * the bill figures. Synthetic fixture only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildKitchenTicket,
  buildManagerTicket,
  buildTicketDocuments,
  defaultEscPosCapabilities,
  encodeTicketEscPos,
  parseKotSnapshot,
  renderTextBundle,
  renderTicketText,
  renderTicketsHtml,
  toKitchenTicketInput,
  type KotSnapshotV1,
} from "../index";

const here = dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(readFileSync(join(here, "fixtures", "snapshot-v1.sample.json"), "utf8"));
const snap = (): KotSnapshotV1 => parseKotSnapshot(structuredClone(raw));
const PRINTED_AT = "2026-12-29T14:05:12.000Z";

/** Every way the kitchen ticket can be output, as text to search. */
function kitchenOutputs(s: KotSnapshotV1, width: 58 | 80): string[] {
  const doc = buildKitchenTicket(toKitchenTicketInput(s), { printedAt: PRINTED_AT });
  const caps = defaultEscPosCapabilities(width);
  const bytes = encodeTicketEscPos(doc, { caps, initialize: true }).bytes;
  return [
    renderTicketText(doc, caps.columns),
    Buffer.from(bytes).toString("latin1"),
    renderTicketsHtml([doc], width),
    JSON.stringify(doc),
  ];
}

const MONEY_WORDS = [/\bRs\b/i, /₹/, /\bINR\b/, /\bpaid\b/i, /cash on delivery/i, /\bonline\b/i, /discount/i, /\btax/i, /item total/i, /\bTOTAL\b/, /\bpayment\b/i, /\bamount\b/i, /\bprice\b/i, /\bfee\b/i, /commission/i, /\bwas\b/];

test("kitchen ticket output contains no money, payment, phone or handover codes (58 mm and 80 mm)", () => {
  const s = snap();
  const forbidden = [
    ...MONEY_WORDS,
    /478(\.00)?\b/, /349\b/, /299\.50/, /813\b/, /1939\.50/, /45\.50/, /1924\b/, /520\b/,
    /9000000001/, /90000 00001/, /4821/, /gm-pickup-synthetic-token-0001/, /PICKUP OTP/, /SCAN QR/,
  ];
  for (const width of [58, 80] as const) {
    for (const out of kitchenOutputs(s, width)) {
      for (const re of forbidden) assert.doesNotMatch(out, re, `kitchen (${width} mm) leaked ${re}`);
    }
  }
});

test("kitchen ticket is unchanged when any money, contact or handover value changes", () => {
  const a = snap();
  const b = snap();
  b.money = {
    ...b.money,
    lines: b.money.lines.map((l) => ({ ...l, amountPaise: l.amountPaise * 7 + 3, catalogPaise: 999999, offerLabel: "MUTATED" })),
    subtotalPaise: 1,
    packagingPaise: 2,
    discountPaise: 3,
    taxesPaise: 4,
    totalPaise: 5,
    paymentMethod: "cod",
    paymentStatus: "pending",
  };
  b.contact.customerPhone = "9999999999";
  b.handover = { selfPickup: false, pickupOtp: "0000", pickupToken: "mutated-token" };
  for (const width of [58, 80] as const) assert.deepEqual(kitchenOutputs(a, width), kitchenOutputs(b, width));
});

test("the kitchen view of a snapshot has no money, contact or handover keys at any depth", () => {
  const keys: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        keys.push(`${path}.${k}`);
        walk(x, `${path}.${k}`);
      }
    }
  };
  walk(toKitchenTicketInput(snap()), "kitchen");
  for (const k of keys) assert.doesNotMatch(k, /money|paise|price|amount|total|contact|phone|handover|otp|token|payment/i, k);
});

test("kitchen ticket modules never import the money formatter", () => {
  for (const f of ["kitchenTicket.ts", "common.ts", "document.ts", "snapshot.ts"]) {
    const src = readFileSync(join(here, f), "utf8");
    assert.doesNotMatch(src, /from\s+["']\.\/money["']/, `${f} imports money.ts`);
    assert.doesNotMatch(src, /from\s+["']\.\/managerTicket["']/, `${f} imports managerTicket.ts`);
  }
});

test("manager ticket keeps the KOT layout and adds the bill figures", () => {
  const doc = buildManagerTicket(snap(), { printedAt: PRINTED_AT });
  const text = renderTicketText(doc, 48);
  for (const expected of [
    "GatiMitra",
    "KITCHEN ORDER TICKET",
    "MANAGER COPY",
    "Synthetic Spice Kitchen",
    "KOT NUMBER",
    "K-0042",
    "GMF900001",
    "Internal Ref",
    "900001",
    "29-Dec-26 07:32 PM",
    "Test Customer / +91 90000 00001",
    "ITEMS (4)",
    "2 x PANEER TIKKA",
    "Rs 478",
    "10% off (was Rs 520)",
    "Rs 299.50",
    "Note for restaurant : - Please pack the gravy separately",
    "Packaging : Don't send cutlery",
    "Items Ordered: 4",
    "Total Units: 7",
    "Item total",
    "Rs 1939.50",
    "Packaging",
    "Rs 30",
    "Discount",
    "-Rs 45.50",
    "TOTAL",
    "Rs 1924",
    "Online - paid",
    "PICKUP OTP",
    "4821",
    "SCAN QR FOR PICKUP",
    "[ PICKUP QR CODE ]",
  ]) {
    // Compare with whitespace collapsed: wrapping and right-alignment insert line breaks / spaces.
    assert.ok(text.replace(/\s+/g, " ").includes(expected), `manager ticket missing "${expected}"\n${text}`);
  }
  assert.doesNotMatch(text, /Taxes/, "taxes line only when non-zero");
});

test("self-pickup orders print no pickup OTP or QR", () => {
  const s = snap();
  s.order.orderType = "self_pickup";
  const text = renderTicketText(buildManagerTicket(s, { printedAt: PRINTED_AT }), 48);
  assert.doesNotMatch(text, /PICKUP OTP|SCAN QR|4821/);
});

test("lines never exceed the paper width; long names wrap (58 mm = 32, 80 mm = 48 columns)", () => {
  const s = snap();
  for (const cols of [32, 48]) {
    for (const doc of buildTicketDocuments(s, ["MANAGER", "KITCHEN"], { printedAt: PRINTED_AT })) {
      for (const line of renderTicketText(doc, cols).split("\n")) {
        assert.ok(Array.from(line).length <= cols, `${doc.kind} ${cols}: "${line}" (${Array.from(line).length})`);
      }
    }
    const text = renderTicketText(buildKitchenTicket(toKitchenTicketInput(s), { printedAt: PRINTED_AT }), cols);
    assert.ok(text.includes("1 x CHICKEN DUM BIRYANI"), "long item name starts on its own line");
    assert.ok(text.includes("SALAN ON THE SIDE"), "long item name wraps instead of being cut");
  }
});

test("large orders: 200 items render on both tickets with a correct unit count", () => {
  const s = snap();
  s.items = Array.from({ length: 200 }, (_, i) => ({ name: `Synthetic item ${i + 1}`, quantity: (i % 3) + 1, variants: [], addons: [], notes: [] }));
  s.money.lines = s.items.map((_, i) => ({ itemIndex: i, amountPaise: 1000 + i, catalogPaise: null, offerLabel: null }));
  const units = s.items.reduce((n, i) => n + i.quantity, 0);
  for (const doc of buildTicketDocuments(s, ["MANAGER", "KITCHEN"], { printedAt: PRINTED_AT })) {
    const text = renderTicketText(doc, 32).replace(/\s+/g, " ");
    assert.ok(text.includes(`ITEMS (200)`));
    assert.ok(text.includes(`Total Units: ${units}`));
    assert.ok(text.includes(`Items Ordered: 200`));
    assert.ok(text.includes("1 x SYNTHETIC ITEM 1"));
    assert.ok(text.includes("SYNTHETIC ITEM 200"));
  }
});

test("Unicode names are kept in text and HTML; ESC/POS text mode reports them as unencodable", () => {
  const s = snap();
  const docs = buildTicketDocuments(s, ["MANAGER", "KITCHEN"], { printedAt: PRINTED_AT });
  for (const doc of docs) {
    const text = renderTicketText(doc, 48);
    assert.ok(text.includes("চিকেন বিরিয়ানি".toUpperCase()));
    assert.ok(text.includes("पनीर बटर मसाला"));
    assert.ok(renderTicketsHtml([doc], 80).includes("চিকেন বিরিয়ানি"));
    const r = encodeTicketEscPos(doc, { caps: defaultEscPosCapabilities(80) });
    assert.ok(r.warnings.includes("UNENCODABLE_TEXT"));
    assert.ok(r.unencodable.includes("চ"));
    assert.ok(r.unencodable.includes("प"));
  }
});

test("bundle order is MANAGER then KITCHEN; one ticket can be printed alone", () => {
  const s = snap();
  const both = renderTextBundle(s, ["KITCHEN", "MANAGER"], { printedAt: PRINTED_AT, columns: 48 });
  assert.ok(both.indexOf("MANAGER COPY") < both.indexOf("KITCHEN COPY"));
  const kitchenOnly = renderTextBundle(s, ["KITCHEN"], { printedAt: PRINTED_AT, columns: 48 });
  assert.ok(!kitchenOnly.includes("MANAGER COPY"));
  assert.ok(kitchenOnly.includes("KITCHEN COPY"));
});

test("a reprint is marked on every ticket", () => {
  const docs = buildTicketDocuments(snap(), ["MANAGER", "KITCHEN"], { printedAt: PRINTED_AT, reprint: true });
  for (const d of docs) assert.ok(renderTicketText(d, 32).includes("*** REPRINT ***"));
  const normal = buildTicketDocuments(snap(), ["MANAGER", "KITCHEN"], { printedAt: PRINTED_AT });
  for (const d of normal) assert.ok(!renderTicketText(d, 32).includes("REPRINT"));
});

test("golden text previews are stable (58 mm and 80 mm)", () => {
  const s = snap();
  const written: string[] = [];
  for (const cols of [32, 48]) {
    const actual = renderTextBundle(s, ["MANAGER", "KITCHEN"], { printedAt: PRINTED_AT, columns: cols });
    const file = join(here, "fixtures", `bundle-${cols}col.golden.txt`);
    let expected: string | null = null;
    try {
      expected = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    } catch {
      expected = null;
    }
    if (expected === null || process.env.KOT_UPDATE_GOLDEN === "1") {
      // First run, or an intended layout change: write the golden file, then review it in git.
      writeFileSync(file, actual, "utf8");
      if (expected === null) written.push(file);
    } else {
      assert.equal(actual, expected, `layout changed for ${cols} columns (KOT_UPDATE_GOLDEN=1 to accept)`);
    }
  }
  assert.deepEqual(written, [], "golden files were missing and have been written; review them and re-run");
});
