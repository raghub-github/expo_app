/**
 * Menu price fingerprint (F-29 / U-18): the menu version must move whenever a
 * displayed price can change, and stay put when only order counters move.
 *
 * The mutation tests change one offer field at a time and price a few menu
 * items with the real pricer and flash overlay. Whenever the priced output
 * differs, the fingerprint must differ too — so a future change to what the
 * pricer reads, without the matching signature change, fails here.
 */
import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import type { MerchantOfferRow, PlatformOfferRow } from "../billing/types.js";
import { overlayFlashSaleOnMenuRows } from "../billing/flashSaleApply.js";
import { flashSaleMenuSignature } from "../billing/flashSale.js";
import {
  itemPricingOfferSignature,
  resolveItemPricing,
  serializeCanonicalPricing,
} from "../pricing/canonicalItemPricing.js";
import { menuEtag, menuPriceFingerprint } from "./menu-price-inputs.js";

// Offer days and windows are store-local (Asia/Kolkata): build instants in IST so the
// checks read the same whatever the server's own zone is. 2026-12-21 is a Monday.
const ist = (h: number, m: number) => new Date(`2026-12-21T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+05:30`);
const NOW = ist(13, 0);
const TODAY = "mon";
const OTHER_DAY = "tue";

function offer(overrides: Partial<MerchantOfferRow> & { offerType: string }): MerchantOfferRow {
  return {
    id: 1,
    offerId: "o1",
    title: "Boost",
    offerSubType: "SPECIFIC_ITEM",
    discountValue: null,
    discountPercentage: 20,
    maxDiscountAmount: null,
    minOrderAmount: null,
    maxOrderAmount: null,
    buyQuantity: null,
    getQuantity: null,
    couponCode: null,
    autoApply: true,
    isStackable: false,
    perOrderLimit: 1,
    firstOrderOnly: false,
    newUserOnly: false,
    maxUsesTotal: null,
    maxUsesPerUser: null,
    currentUses: 0,
    applicableOnDays: null,
    applicableTimeStart: null,
    applicableTimeEnd: null,
    maxDiscountPerOrder: null,
    metadata: { conditions_mode: "boost", menu_item_ids: ["10"] },
    displayPriority: 10,
    priority: 10,
    createdSourcePlatform: "MERCHANT_APP",
    createdByRole: "MERCHANT",
    approvalStatus: "AUTO_APPROVED",
    ...overrides,
  };
}

function flash(overrides: Partial<PlatformOfferRow> = {}): PlatformOfferRow {
  return {
    id: 7,
    name: "Flash",
    couponCode: "FLASH9",
    promoConfig: { auto_apply: true },
    serviceType: "FOOD",
    discountType: "FIXED",
    valueNumeric: null,
    deliveryDiscountType: null,
    deliveryDiscountValue: null,
    offerKind: "FLASH_SALE",
    offerAudience: "CUSTOMER",
    fundingMode: "PLATFORM_ONLY",
    platformSharePct: 100,
    merchantSharePct: 0,
    maxPlatformContribution: null,
    maxMerchantContribution: null,
    targetScope: "MERCHANT",
    geoLevel: null,
    geoIds: [],
    merchantIds: [42],
    customerSegment: "ALL",
    minOrderAmount: null,
    maxDiscountAmount: null,
    buyQty: null,
    getQty: null,
    isStackable: false,
    exclusionGroup: null,
    startsAt: null,
    endsAt: null,
    budgetTotal: 10000,
    budgetUsed: 0,
    maxUsesTotal: null,
    maxUsesPerUser: 1,
    maxUsesPerDay: null,
    maxUsesPerMonth: null,
    consumeMode: "ON_PLACED",
    restoreOnCancel: true,
    restoreOnRefund: true,
    priority: 0,
    isHidden: false,
    conditions: {
      menu_item_ids: ["10"],
      flash_sale_items: [{ menu_item_id: "10", flash_price: 9 }],
      max_flash_quantity: 1,
    },
    ...overrides,
  };
}

const ITEMS: Array<{ id: number; item_id: string | null; net: number }> = [
  { id: 10, item_id: "10", net: 149 },
  { id: 11, item_id: "11_large", net: 220 },
  { id: 12, item_id: null, net: 80 },
];

/** What the customer menu shows for ITEMS: the same steps as applyCanonicalCustomerMenuPrices. */
function priceMenu(commissionPercent: number, offers: MerchantOfferRow[], flashOffers: PlatformOfferRow[]) {
  const rows = ITEMS.map((it) => {
    const priced = resolveItemPricing({
      baseCtmUnit: it.net,
      quantity: 1,
      commissionPercent,
      offers,
      menuItemId: it.id,
      extraAliases: it.item_id ? [it.item_id] : [],
      now: NOW,
    });
    return {
      id: it.id,
      item_id: it.item_id,
      selling_price: priced.customerItemPriceUnit.toFixed(2),
      canonical_pricing: serializeCanonicalPricing(priced) as Record<string, unknown>,
      in_stock: true,
      is_active: true,
    };
  });
  overlayFlashSaleOnMenuRows(rows, flashOffers);
  return JSON.stringify(rows);
}

const fp = (commissionPercent: number, offers: MerchantOfferRow[], flashShared: PlatformOfferRow[]) =>
  menuPriceFingerprint({ commissionPercent, offers, flashShared, now: NOW });

describe("menu price fingerprint follows every merchant-offer field the pricer reads", () => {
  const bases: Array<[string, MerchantOfferRow[]]> = [
    ["% boost on one item", [offer({ offerType: "PERCENTAGE" })]],
    ["flat store-wide boost", [offer({ offerType: "FLAT", discountPercentage: null, discountValue: 15, offerSubType: null, metadata: { display_surface: "item" } })]],
    ["two competing boosts", [
      offer({ offerType: "PERCENTAGE", id: 1, displayPriority: 10 }),
      offer({ offerType: "PERCENTAGE", id: 2, title: "Second", discountPercentage: 35, displayPriority: 5, metadata: { conditions_mode: "boost", menu_item_ids: ["10", "11"] } }),
    ]],
    ["BOGO owning an item plus a boost", [
      offer({ offerType: "BOGO", id: 3, metadata: { menu_item_ids: ["11"] } }),
      offer({ offerType: "PERCENTAGE", id: 4, offerSubType: null, metadata: { display_surface: "both" } }),
    ]],
    ["timed boost (active now)", [offer({ offerType: "PERCENTAGE", applicableOnDays: [TODAY], applicableTimeStart: "12:00", applicableTimeEnd: "14:00" })]],
  ];
  const mutations: Array<[string, Partial<MerchantOfferRow>]> = [
    ["id", { id: 99 }],
    ["title", { title: "Renamed" }],
    ["title empty", { title: "" }],
    ["type -> FLAT", { offerType: "FLAT", discountValue: 12 }],
    ["type -> PERCENTAGE", { offerType: "PERCENTAGE" }],
    ["type -> BOGO", { offerType: "BOGO" }],
    ["type -> CART_PERCENTAGE", { offerType: "CART_PERCENTAGE" }],
    ["sub-type store-wide", { offerSubType: null }],
    ["percentage", { discountPercentage: 45 }],
    ["percentage cleared, value as %", { discountPercentage: null, discountValue: 30 }],
    ["flat value", { discountValue: 22 }],
    ["max discount", { maxDiscountAmount: 5 }],
    ["max per order", { maxDiscountPerOrder: 3 }],
    ["priority", { displayPriority: 1 }],
    ["priority high", { displayPriority: 99 }],
    ["other day", { applicableOnDays: [OTHER_DAY] }],
    ["window passed", { applicableTimeStart: "09:00", applicableTimeEnd: "11:00" }],
    ["window later", { applicableTimeStart: "15:00", applicableTimeEnd: "18:00" }],
    ["precision mode", { metadata: { conditions_mode: "precision", menu_item_ids: ["10"] } }],
    ["sheet surface", { offerSubType: null, metadata: { display_surface: "sheet" } }],
    ["other target", { metadata: { conditions_mode: "boost", menu_item_ids: ["12"] } }],
    ["more targets", { metadata: { conditions_mode: "boost", menu_item_ids: ["10", "11"] } }],
    ["target via alias", { metadata: { conditions_mode: "boost", menu_item_ids: ["11_large"] } }],
  ];

  for (const [label, base] of bases) {
    it(`${label}: a price change always changes the fingerprint`, () => {
      const before = priceMenu(18, base, []);
      const fpBefore = fp(18, base, []);
      let priceChanges = 0;
      for (const [m, patch] of mutations) {
        for (let i = 0; i < base.length; i++) {
          const next = base.map((o, j) => (j === i ? { ...o, ...patch } : o));
          const after = priceMenu(18, next, []);
          if (after !== before) {
            priceChanges++;
            assert.notEqual(fp(18, next, []), fpBefore, `${label} / offer ${i} / ${m}: price moved, fingerprint did not`);
          }
        }
      }
      assert.ok(priceChanges >= 5, `${label}: the mutations must actually move prices (moved ${priceChanges})`);
    });
  }

  it("usage counters and order-level limits do not change it", () => {
    const base = [offer({ offerType: "PERCENTAGE" })];
    const f0 = fp(18, base, []);
    for (const patch of [
      { currentUses: 57 },
      { maxUsesTotal: 1000 },
      { maxUsesPerUser: 2 },
      { minOrderAmount: 199 },
      { perOrderLimit: 3 },
      { offerId: "renamed-code" },
    ] satisfies Array<Partial<MerchantOfferRow>>) {
      const next = [{ ...base[0]!, ...patch }];
      assert.equal(priceMenu(18, next, []), priceMenu(18, base, []), "control: the pricer ignores it");
      assert.equal(fp(18, next, []), f0, `fingerprint moved for ${Object.keys(patch)[0]}`);
    }
  });

  it("offer order and target order do not change it", () => {
    const a = offer({ offerType: "PERCENTAGE", id: 1, metadata: { conditions_mode: "boost", menu_item_ids: ["10", "11"] } });
    const b = offer({ offerType: "FLAT", id: 2, discountValue: 10, metadata: { conditions_mode: "boost", menu_item_ids: ["12"] } });
    const a2 = { ...a, metadata: { conditions_mode: "boost", menu_item_ids: ["11", "10"] } };
    assert.equal(fp(18, [a, b], []), fp(18, [b, a2], []));
  });

  it("a timed offer's window opening or closing changes it with no row written", () => {
    const timed = [offer({ offerType: "PERCENTAGE", applicableTimeStart: "13:30", applicableTimeEnd: "14:00" })];
    const at = (h: number, m: number) => menuPriceFingerprint({ commissionPercent: 18, offers: timed, flashShared: [], now: ist(h, m) });
    assert.equal(at(13, 0), at(13, 29), "closed: stable");
    assert.notEqual(at(13, 29), at(13, 30), "opens");
    assert.equal(at(13, 30), at(13, 59), "open: stable");
    assert.notEqual(at(14, 0), at(14, 1), "closes");
  });

  it("commission percent changes it", () => {
    const base = [offer({ offerType: "PERCENTAGE" })];
    assert.notEqual(fp(18, base, []), fp(18.5, base, []));
    assert.notEqual(priceMenu(18, base, []), priceMenu(18.5, base, []), "control");
  });
});

describe("menu price fingerprint follows the flash-sale fields the overlay reads", () => {
  const mutations: Array<[string, Partial<PlatformOfferRow>]> = [
    ["id", { id: 70 }],
    ["flash price", { conditions: { flash_sale_items: [{ menu_item_id: "10", flash_price: 19 }], max_flash_quantity: 1 } }],
    ["another item", { conditions: { flash_sale_items: [{ menu_item_id: "10", flash_price: 9 }, { menu_item_id: "12", flash_price: 49 }], max_flash_quantity: 1 } }],
    ["other item", { conditions: { flash_sale_items: [{ menu_item_id: "11_large", flash_price: 99 }], max_flash_quantity: 1 } }],
    ["quantity cap", { conditions: { flash_sale_items: [{ menu_item_id: "10", flash_price: 9 }], max_flash_quantity: 3 } }],
    ["camel-case keys", { conditions: { flashSaleItems: [{ menuItemId: "10", flashPrice: 29 }], maxFlashQuantity: 2 } }],
  ];

  it("a price or payload change always changes the fingerprint", () => {
    const base = [flash()];
    const before = priceMenu(18, [], base);
    const f0 = fp(18, [], base);
    let changes = 0;
    for (const [m, patch] of mutations) {
      const next = [{ ...base[0]!, ...patch }];
      if (priceMenu(18, [], next) !== before) {
        changes++;
        assert.notEqual(fp(18, [], next), f0, `${m}: payload moved, fingerprint did not`);
      }
    }
    assert.ok(changes >= 5, `mutations must move the payload (moved ${changes})`);
    assert.notEqual(fp(18, [], []), f0, "a flash sale ending (dropped by the loader) changes it");
  });

  it("budget use and display-only fields do not change it", () => {
    const base = [flash()];
    for (const patch of [{ budgetUsed: 2500 }, { maxUsesTotal: 500 }, { name: "Renamed" }, { couponCode: "OTHER" }] satisfies Array<Partial<PlatformOfferRow>>) {
      const next = [{ ...base[0]!, ...patch }];
      assert.equal(priceMenu(18, [], next), priceMenu(18, [], base), "control: the overlay ignores it");
      assert.equal(fp(18, [], next), fp(18, [], base), `fingerprint moved for ${Object.keys(patch)[0]}`);
    }
    assert.deepEqual(flashSaleMenuSignature([flash({ id: 2 }), flash({ id: 1 })]), flashSaleMenuSignature([flash({ id: 1 }), flash({ id: 2 })]));
  });
});

test("itemPricingOfferSignature is deterministic and leaves inactive boosts out", () => {
  const live = offer({ offerType: "PERCENTAGE" });
  const later = offer({ offerType: "PERCENTAGE", id: 5, applicableOnDays: [OTHER_DAY] });
  assert.deepEqual(itemPricingOfferSignature([live, later], NOW), itemPricingOfferSignature([later, live], NOW));
  assert.deepEqual(itemPricingOfferSignature([live, later], NOW), itemPricingOfferSignature([live], NOW));
});

test("menuEtag: the signed-out form is unchanged; signed-in customers get their own tag", () => {
  assert.equal(menuEtag("GMS1", 1766300000000, null), '"gm-menu-GMS1-1766300000000"');
  assert.equal(menuEtag("GMS1", 1766300000000, undefined), '"gm-menu-GMS1-1766300000000"');
  assert.equal(menuEtag("GMS1", 1766300000000, 0), '"gm-menu-GMS1-1766300000000"');
  const a = menuEtag("GMS1", 1766300000000, 41);
  const b = menuEtag("GMS1", 1766300000000, 42);
  assert.match(a, /^"gm-menu-GMS1-1766300000000-u[0-9a-f]{10}"$/);
  assert.notEqual(a, b);
  assert.equal(a, menuEtag("GMS1", 1766300000000, 41), "stable per customer");
});
