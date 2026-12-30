/**
 * The backend's KOT snapshot builder against the device-side contract (packages/kot-print):
 *   - its output passes the device validator (parseKotSnapshot) unchanged;
 *   - it has exactly the shape of the shared synthetic sample fixture (no missing / extra keys);
 *   - money comes from the merchant-bill rules (net line amounts, strike-through for offers);
 *   - self-pickup orders carry no pickup OTP / QR token; cutlery lines go to packaging, not notes;
 *   - the kitchen view of a built snapshot contains no amounts, phone or pickup codes.
 * Synthetic data only; no database.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseKotSnapshot, toKitchenTicketInput } from "../../../../packages/kot-print/src/engine/snapshot";
import { buildKitchenTicket } from "../../../../packages/kot-print/src/engine/kitchenTicket";
import { renderTicketText } from "../../../../packages/kot-print/src/engine/document";
import { buildKotSnapshot, deriveCrn, formatStoreAddress, orderNotesFrom, packagingFrom, type KotStoreInfo } from "./kot-print.snapshot.js";
import type { MerchantFoodOrderDto } from "../merchant-partner/merchant-food-orders.service.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(path.join(here, "../../../../packages/kot-print/src/engine/fixtures/snapshot-v1.sample.json"), "utf8"),
) as unknown;

const store: KotStoreInfo = {
  storeName: "Synthetic Spice Kitchen",
  displayName: null,
  fullAddress: "12 Synthetic Lane",
  landmark: "Near Test Park",
  city: "Kolkata",
  state: "West Bengal",
  postalCode: "700001",
};

/** Only the DTO fields the builder reads; the rest of the DTO is irrelevant here. */
function order(over: Partial<Record<string, unknown>> = {}): MerchantFoodOrderDto {
  return {
    orders_core_id: 900001,
    orders_food_id: 800001,
    core_only: false,
    formatted_order_id: "#GMF900001",
    kot_number: "K-0042",
    delivery_type: "GATIMITRA_RIDER",
    created_at: "2026-12-29T13:55:00.000Z",
    accepted_at: "2026-12-29T13:57:00.000Z",
    is_scheduled_order: false,
    scheduled_delivery_summary: null,
    veg_non_veg: "veg",
    customer_name: "Synthetic Customer",
    customer_phone: "9000000001",
    pickup_otp: "4821",
    pickup_token: "gm-pickup-synthetic-token-0001",
    merchant_instructions_list: JSON.stringify(["Less oil please", "No cutlery", "less oil please"]),
    requires_utensils: false,
    delivery_instructions: null,
    payment_method: "online",
    payment_status: "completed",
    pricing: { subtotal: 998, packaging: 30, discount: 45.5, taxes: 0, total: 982.5 },
    items: [
      {
        qty: 2,
        name: "Paneer Tikka",
        price: 520,
        catalog_line_total: 520,
        net_line_total: 478,
        offer_label: "8% off",
        offer_discount: 42,
        is_item_promo: true,
        customization_lines: [
          { kind: "variant", name: "Half", amount: 0 },
          { kind: "addon", name: "Extra cheese", amount: 40 },
          { kind: "note", name: "Make it spicy", amount: 0 },
        ],
      },
      { qty: 1, name: "চিকেন বিরিয়ানি", price: 520, customization_lines: [] },
    ],
    ...over,
  } as unknown as MerchantFoodOrderDto;
}

const build = (o = order()) => buildKotSnapshot({ order: o, store, kotNumber: null, pickupToken: null, builtAt: new Date("2026-12-29T14:00:00.000Z") });

/** Recursive key shape: objects → sorted keys with child shapes; arrays → shape of the first element. */
function shape(v: unknown): unknown {
  if (Array.isArray(v)) return v.length ? [shape(v[0])] : [];
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, shape((v as Record<string, unknown>)[k])]));
  }
  return "leaf";
}

test("built snapshot passes the device validator and matches the shared fixture's shape", () => {
  const snap = build();
  assert.deepEqual(parseKotSnapshot(snap), snap, "the validator accepts it unchanged");
  assert.deepEqual(parseKotSnapshot(fixture), fixture, "the shared fixture is valid too");
  assert.deepEqual(shape(snap), shape(fixture), "same keys at every level as the device-side fixture");
});

test("order, store and items are copied faithfully", () => {
  const s = build();
  assert.equal(s.order.publicOrderId, "GMF900001");
  assert.equal(s.order.crn, "0001");
  assert.equal(s.order.kotNumber, "K-0042");
  assert.equal(s.order.ordersFoodId, 800001);
  assert.equal(s.store.name, "Synthetic Spice Kitchen");
  assert.equal(s.store.address, "12 Synthetic Lane, Near Test Park, Kolkata, West Bengal - 700001");
  assert.deepEqual(s.items[0], {
    name: "Paneer Tikka",
    quantity: 2,
    variants: ["Half"],
    addons: [{ name: "Extra cheese", quantity: null }],
    notes: ["Make it spicy"],
  });
  assert.equal(s.items[1]!.name, "চিকেন বিরিয়ানি", "Unicode names are kept");
  assert.deepEqual(s.orderNotes, ["Less oil please"], "cutlery lines and duplicates are not notes");
  assert.equal(s.packaging, "Don't send cutlery");
});

test("money follows the merchant-bill rules, in integer paise", () => {
  const s = build();
  assert.deepEqual(s.money.lines[0], { itemIndex: 0, amountPaise: 47800, catalogPaise: 52000, offerLabel: "8% off" });
  assert.deepEqual(s.money.lines[1], { itemIndex: 1, amountPaise: 52000, catalogPaise: null, offerLabel: null });
  assert.equal(s.money.subtotalPaise, 99800);
  assert.equal(s.money.packagingPaise, 3000);
  assert.equal(s.money.discountPaise, 4550);
  assert.equal(s.money.totalPaise, 98250);
  assert.equal(s.money.currency, "INR");
  for (const v of [s.money.subtotalPaise, s.money.totalPaise, ...s.money.lines.map((l) => l.amountPaise)]) {
    assert.ok(Number.isInteger(v) && v >= 0);
  }
});

test("self-pickup orders carry no pickup OTP or QR token", () => {
  const s = build(order({ delivery_type: "SELF_PICKUP" }));
  assert.equal(s.handover.selfPickup, true);
  assert.equal(s.handover.pickupOtp, null);
  assert.equal(s.handover.pickupToken, null);
  const r = build();
  assert.equal(r.handover.selfPickup, false);
  assert.equal(r.handover.pickupOtp, "4821");
});

test("the kitchen view of a built snapshot has no money, phone or pickup codes", () => {
  const s = build();
  const text = renderTicketText(buildKitchenTicket(toKitchenTicketInput(s), { printedAt: new Date("2026-12-29T14:00:00.000Z") }), 48);
  for (const banned of ["478", "520", "998", "982", "45.5", "Rs", "₹", "9000000001", "4821", "gm-pickup", "online", "paid"]) {
    assert.ok(!text.includes(banned), `kitchen ticket must not contain ${JSON.stringify(banned)}`);
  }
  assert.ok(text.includes("PANEER TIKKA"));
});

test("helpers", () => {
  assert.equal(deriveCrn("GMF900001"), "0001");
  assert.equal(deriveCrn("GMF12"), "0012");
  assert.equal(deriveCrn("ABC"), "ABC");
  assert.deepEqual(orderNotesFrom("plain note"), ["plain note"]);
  assert.deepEqual(orderNotesFrom(null), []);
  assert.equal(packagingFrom({ requires_utensils: true, delivery_instructions: null }), "Send cutlery & utensils");
  assert.equal(packagingFrom({ requires_utensils: null, delivery_instructions: "Ring bell | Send cutlery" }), "Send cutlery");
  assert.equal(packagingFrom({ requires_utensils: null, delivery_instructions: null }), null);
  assert.equal(formatStoreAddress({ ...store, fullAddress: null, landmark: null }), "Kolkata, West Bengal - 700001");
});
