/**
 * U-26: daily usage caps follow the Indian calendar day (00:00 Asia/Kolkata);
 * weekly, monthly, yearly and lifetime caps keep their previous periods.
 * Run under TZ=UTC, Asia/Kolkata and America/Los_Angeles (CI three-zone step):
 * the results must not depend on the server zone.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { __resetBusinessTimeForTests } from "../../lib/business-time.js";
import { couponUsagePeriodStarts } from "./checkoutCouponUsage.service.js";
import { countPlatformOfferPeerUsages, platformOfferUsageDayStart } from "./platformOfferUsage.service.js";

const ist = (date: string, hhmmss: string) => new Date(`${date}T${hhmmss}+05:30`);
// 2026-12-23 is a Wednesday.
const WED = "2026-12-23";

/** The period starts before U-26 (all UTC), as the code computed them. */
function previousStarts(now: Date) {
  const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const startOfWeek = new Date(startOfDay);
  startOfWeek.setUTCDate(startOfWeek.getUTCDate() - now.getUTCDay());
  return {
    day: startOfDay,
    week: startOfWeek,
    month: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    year: new Date(Date.UTC(now.getUTCFullYear(), 0, 1)),
  };
}

afterEach(() => {
  delete process.env.BUSINESS_TIME_ZONE;
  __resetBusinessTimeForTests();
});

describe(`usage cap periods (process TZ=${process.env.TZ ?? "unset"})`, () => {
  it("coupon day starts at 00:00 IST; week, month and year are unchanged", () => {
    for (const t of ["00:00:00", "05:00:00", "05:29:59", "05:30:00", "06:00:00", "23:59:59"]) {
      const now = ist(WED, t);
      const got = couponUsagePeriodStarts(now);
      assert.equal(got.day.toISOString(), ist(WED, "00:00:00").toISOString(), `day at ${t}`);
      const prev = previousStarts(now);
      assert.equal(got.week.toISOString(), prev.week.toISOString(), `week at ${t}`);
      assert.equal(got.month.toISOString(), prev.month.toISOString(), `month at ${t}`);
      assert.equal(got.year.toISOString(), prev.year.toISOString(), `year at ${t}`);
    }
  });

  it("uses at 05:00 and 06:00 IST fall on the same day (one day, not two)", () => {
    const first = ist(WED, "05:00:00");
    const second = ist(WED, "06:00:00");
    const day = couponUsagePeriodStarts(second).day;
    assert.ok(first >= day, "the 05:00 use counts in the 06:00 day");
    // Before U-26 it did not: the UTC day started at 05:30 IST.
    assert.ok(first < previousStarts(second).day);
    assert.equal(platformOfferUsageDayStart(second).toISOString(), day.toISOString());
  });

  it("the day resets at IST midnight, not 05:30 IST", () => {
    const lateUse = ist(WED, "23:50:00");
    const nextMorning = ist("2026-12-24", "00:10:00");
    assert.ok(lateUse < couponUsagePeriodStarts(nextMorning).day, "a new day at 00:00 IST");
    assert.ok(lateUse >= previousStarts(nextMorning).day, "before: still the same UTC day");
  });

  it("placement re-check: day count follows IST, month and lifetime unchanged", () => {
    const customerId = 77;
    const now = ist(WED, "06:00:00");
    const rows = [
      { id: 1, customerId, appliedAt: ist(WED, "05:00:00") }, // same IST day, previous UTC day
      { id: 2, customerId, appliedAt: ist("2026-12-22", "23:00:00") }, // yesterday IST
      { id: 3, customerId: 78, appliedAt: ist(WED, "05:10:00") }, // another customer
      { id: 4, customerId, appliedAt: ist(WED, "06:00:00") }, // the row being placed
      { id: 5, customerId, appliedAt: "2026-11-30T20:00:00.000Z" }, // 01:30 IST Dec 1 = UTC Nov 30
    ];
    const got = countPlatformOfferPeerUsages(rows, { customerId, excludeUsageId: 4, now });
    assert.equal(got.userDay, 1, "only the 05:00 IST use is today");
    assert.equal(got.userLifetime, 3);
    assert.equal(got.lifeTotal, 4);
    // UTC month (unchanged): Dec 1 01:30 IST is Nov 30 in UTC, so not this month.
    assert.equal(got.userMonth, 2);
  });

  it("BUSINESS_TIME_ZONE override moves the day start", () => {
    process.env.BUSINESS_TIME_ZONE = "UTC";
    __resetBusinessTimeForTests();
    const now = ist(WED, "06:00:00");
    assert.equal(couponUsagePeriodStarts(now).day.toISOString(), previousStarts(now).day.toISOString());
  });
});
