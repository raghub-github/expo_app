import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { __resetBusinessTimeForTests } from "../../lib/business-time.js";
import { merchantOfferScheduleOpen, msUntilMerchantOfferScheduleChange, type MerchantOfferSchedule } from "./merchantOfferSchedule.js";
import { menuPriceFingerprint, menuPriceInputsExpiresAt, MENU_PRICE_INPUTS_MEMO_MS } from "../merchants/menu-price-inputs.js";
import type { MerchantOfferRow, PlatformOfferRow } from "./types.js";

// 2026-12-21 is a Monday. All instants are written in IST (+05:30).
const ist = (date: string, hhmmss: string) => new Date(`${date}T${hhmmss}+05:30`);
const MON = "2026-12-21";
const TUE = "2026-12-22";

function sched(s: Partial<MerchantOfferSchedule>): MerchantOfferSchedule {
  return { applicableOnDays: null, applicableTimeStart: null, applicableTimeEnd: null, ...s };
}

afterEach(() => {
  delete process.env.BUSINESS_TIME_ZONE;
  __resetBusinessTimeForTests();
});

describe("merchant offer schedule — store local time (Asia/Kolkata)", () => {
  it("no days and no window: always open", () => {
    assert.equal(merchantOfferScheduleOpen(sched({}), ist(MON, "03:00:00")), true);
  });

  it("activation and expiry of an 18:00–22:00 window (end minute inclusive)", () => {
    const o = sched({ applicableTimeStart: "18:00", applicableTimeEnd: "22:00" });
    assert.equal(merchantOfferScheduleOpen(o, ist(MON, "17:59:59")), false);
    assert.equal(merchantOfferScheduleOpen(o, ist(MON, "18:00:00")), true);
    assert.equal(merchantOfferScheduleOpen(o, ist(MON, "22:00:59")), true);
    assert.equal(merchantOfferScheduleOpen(o, ist(MON, "22:01:00")), false);
  });

  it("an 18:30 IST order is in an 18:00–22:00 offer on a UTC server (was 13:00 server time before)", () => {
    const prev = process.env.TZ;
    try {
      process.env.TZ = "UTC";
      const o = sched({ applicableTimeStart: "18:00", applicableTimeEnd: "22:00" });
      const at = ist(MON, "18:30:00");
      assert.equal(at.getHours(), 13, "server clock reads UTC");
      assert.equal(merchantOfferScheduleOpen(o, at), true);
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  });

  it("weekday selection uses the local day, across the UTC date boundary", () => {
    const monOnly = sched({ applicableOnDays: ["MONDAY"] });
    // 00:10 IST Monday is still Sunday in UTC
    assert.equal(merchantOfferScheduleOpen(monOnly, ist(MON, "00:10:00")), true);
    // 23:59 IST Sunday
    assert.equal(merchantOfferScheduleOpen(monOnly, ist("2026-12-20", "23:59:59")), false);
    // 05:29 IST Tuesday is still Monday in UTC
    assert.equal(merchantOfferScheduleOpen(monOnly, ist(TUE, "05:29:00")), false);
    assert.equal(merchantOfferScheduleOpen(sched({ applicableOnDays: ["Tue", "wed"] }), ist(TUE, "05:29:00")), true);
  });

  it("days and window together", () => {
    const o = sched({ applicableOnDays: ["mon"], applicableTimeStart: "11:00", applicableTimeEnd: "15:00" });
    assert.equal(merchantOfferScheduleOpen(o, ist(MON, "12:00:00")), true);
    assert.equal(merchantOfferScheduleOpen(o, ist(TUE, "12:00:00")), false);
    assert.equal(merchantOfferScheduleOpen(o, ist(MON, "16:00:00")), false);
  });

  it("a window past midnight stays open across midnight (U-25)", () => {
    const o = sched({ applicableTimeStart: "22:00", applicableTimeEnd: "02:00" });
    assert.equal(merchantOfferScheduleOpen(o, ist(MON, "21:59:59")), false);
    for (const t of ["22:00:00", "23:30:00", "23:59:59"]) assert.equal(merchantOfferScheduleOpen(o, ist(MON, t)), true, t);
    for (const t of ["00:00:00", "01:30:00", "02:00:59"]) assert.equal(merchantOfferScheduleOpen(o, ist(TUE, t)), true, t);
    for (const t of ["02:01:00", "03:00:00", "12:00:00", "21:59:00"]) assert.equal(merchantOfferScheduleOpen(o, ist(TUE, t)), false, t);
  });

  it("an overnight window belongs to the weekday on which it starts (U-25)", () => {
    const monOnly = sched({ applicableOnDays: ["MONDAY"], applicableTimeStart: "22:00", applicableTimeEnd: "02:00" });
    assert.equal(merchantOfferScheduleOpen(monOnly, ist(MON, "23:00:00")), true, "Monday 23:00");
    assert.equal(merchantOfferScheduleOpen(monOnly, ist(TUE, "01:00:00")), true, "Tuesday 01:00 is Monday's window");
    assert.equal(merchantOfferScheduleOpen(monOnly, ist(TUE, "23:00:00")), false, "Tuesday 23:00 is Tuesday's window");
    assert.equal(merchantOfferScheduleOpen(monOnly, ist(MON, "01:00:00")), false, "Monday 01:00 is Sunday's window");
    assert.equal(merchantOfferScheduleOpen(monOnly, ist(TUE, "02:01:00")), false, "after the window");
    // Sunday-only window spills into Monday morning (week wrap).
    const sunOnly = sched({ applicableOnDays: ["sun"], applicableTimeStart: "23:00", applicableTimeEnd: "01:00" });
    assert.equal(merchantOfferScheduleOpen(sunOnly, ist(MON, "00:30:00")), true);
    assert.equal(merchantOfferScheduleOpen(sunOnly, ist("2026-12-20", "00:30:00")), false, "Sunday 00:30 is Saturday's window");
  });

  it("the overnight rule is the same on UTC, IST and Los Angeles servers", () => {
    const prev = process.env.TZ;
    const monOnly = sched({ applicableOnDays: ["MONDAY"], applicableTimeStart: "22:00", applicableTimeEnd: "02:00" });
    try {
      for (const tz of ["UTC", "Asia/Kolkata", "America/Los_Angeles"]) {
        process.env.TZ = tz;
        __resetBusinessTimeForTests();
        assert.equal(merchantOfferScheduleOpen(monOnly, ist(MON, "23:00:00")), true, tz);
        assert.equal(merchantOfferScheduleOpen(monOnly, ist(TUE, "01:00:00")), true, tz);
        assert.equal(merchantOfferScheduleOpen(monOnly, ist(TUE, "23:00:00")), false, tz);
      }
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  });

  it("only one end set: no window restriction (unchanged)", () => {
    assert.equal(merchantOfferScheduleOpen(sched({ applicableTimeStart: "18:00" }), ist(MON, "03:00:00")), true);
    assert.equal(merchantOfferScheduleOpen(sched({ applicableTimeEnd: "02:00" }), ist(MON, "03:00:00")), true);
  });

  it("stored seconds and unpadded hours read as clock times; non-times keep the offer closed", () => {
    const secs = sched({ applicableTimeStart: "18:00:00", applicableTimeEnd: "22:00:00" });
    assert.equal(merchantOfferScheduleOpen(secs, ist(MON, "18:00:00")), true);
    assert.equal(merchantOfferScheduleOpen(sched({ applicableTimeStart: "9:00", applicableTimeEnd: "10:00" }), ist(MON, "09:30:00")), true);
    assert.equal(merchantOfferScheduleOpen(sched({ applicableTimeStart: "evening", applicableTimeEnd: "22:00" }), ist(MON, "19:00:00")), false);
  });

  it("an unknown day token never matches", () => {
    assert.equal(merchantOfferScheduleOpen(sched({ applicableOnDays: ["holiday"] }), ist(MON, "12:00:00")), false);
  });
});

describe("next schedule change", () => {
  it("window start, minute after end, local midnight for day lists", () => {
    const w = [sched({ applicableTimeStart: "18:00", applicableTimeEnd: "22:00" })];
    assert.equal(msUntilMerchantOfferScheduleChange(w, ist(MON, "17:59:30")), 30_000);
    assert.equal(msUntilMerchantOfferScheduleChange(w, ist(MON, "22:00:10")), 50_000);
    const d = [sched({ applicableOnDays: ["mon"] })];
    assert.equal(msUntilMerchantOfferScheduleChange(d, ist(MON, "23:59:00")), 60_000);
    assert.equal(msUntilMerchantOfferScheduleChange([sched({})], ist(MON, "12:00:00")), null);
  });

  it("an overnight window changes at its start and the next morning", () => {
    const w = [sched({ applicableTimeStart: "22:00", applicableTimeEnd: "02:00" })];
    assert.equal(msUntilMerchantOfferScheduleChange(w, ist(MON, "21:59:00")), 60_000);
    assert.equal(msUntilMerchantOfferScheduleChange(w, ist(MON, "23:00:00")), 3 * 60 * 60_000 + 60_000, "closes 02:01");
  });
});

function boost(s: Partial<MerchantOfferRow>): MerchantOfferRow {
  return {
    id: 9,
    offerType: "PERCENTAGE",
    title: "Evening 20%",
    discountPercentage: 20,
    discountValue: null,
    maxDiscountAmount: null,
    minOrderAmount: null,
    maxDiscountPerOrder: null,
    applicableOnDays: null,
    applicableTimeStart: null,
    applicableTimeEnd: null,
    firstOrderOnly: false,
    newUserOnly: false,
    maxUsesPerUser: null,
    displayPriority: 0,
    isStackable: true,
    metadata: { conditions_mode: "boost", menu_item_ids: ["10"] },
    ...s,
  } as MerchantOfferRow;
}

describe("menu version / ETag at an offer window transition", () => {
  const offers = [boost({ applicableTimeStart: "18:00", applicableTimeEnd: "22:00" })];
  const fpAt = (d: Date) => menuPriceFingerprint({ commissionPercent: 18, offers, flashShared: [], now: d });

  it("fingerprint is stable inside each state and changes exactly at 18:00 and 22:01 IST", () => {
    assert.equal(fpAt(ist(MON, "17:00:00")), fpAt(ist(MON, "17:59:59")));
    assert.notEqual(fpAt(ist(MON, "17:59:59")), fpAt(ist(MON, "18:00:00")));
    assert.equal(fpAt(ist(MON, "18:00:00")), fpAt(ist(MON, "22:00:59")));
    assert.notEqual(fpAt(ist(MON, "22:00:59")), fpAt(ist(MON, "22:01:00")));
    assert.equal(fpAt(ist(MON, "17:59:59")), fpAt(ist(MON, "22:01:00")), "closed before and after");
  });

  it("the same instant gives the same fingerprint on a UTC server and an IST server", () => {
    const prev = process.env.TZ;
    try {
      process.env.TZ = "UTC";
      const a = fpAt(ist(MON, "18:30:00"));
      process.env.TZ = "Asia/Kolkata";
      __resetBusinessTimeForTests();
      const b = fpAt(ist(MON, "18:30:00"));
      assert.equal(a, b);
      assert.notEqual(a, fpAt(ist(MON, "17:30:00")));
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  });

  it("memoised price inputs expire at the transition, never later than MEMO_MS", () => {
    const loaded = ist(MON, "17:59:59").getTime();
    assert.equal(menuPriceInputsExpiresAt({ offers, flashShared: [] }, loaded), ist(MON, "18:00:00").getTime());
    const early = ist(MON, "16:00:00").getTime();
    assert.equal(menuPriceInputsExpiresAt({ offers, flashShared: [] }, early), early + MENU_PRICE_INPUTS_MEMO_MS);
    const closing = ist(MON, "22:00:59.500").getTime();
    assert.equal(menuPriceInputsExpiresAt({ offers, flashShared: [] }, closing), ist(MON, "22:01:00").getTime());
  });

  it("a flash sale ending inside the memo window shortens it", () => {
    const loaded = ist(MON, "12:00:00").getTime();
    const flash = [{ id: 1, startsAt: null, endsAt: new Date(loaded + 500) } as unknown as PlatformOfferRow];
    assert.equal(menuPriceInputsExpiresAt({ offers: [], flashShared: flash }, loaded), loaded + 501);
  });
});
