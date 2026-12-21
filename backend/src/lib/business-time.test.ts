import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  DEFAULT_BUSINESS_TIME_ZONE,
  __resetBusinessTimeForTests,
  businessClock,
  businessTimeZone,
  isValidTimeZone,
  minuteInDailyWindow,
  msUntilLocalMinute,
  msUntilNextLocalBoundary,
  parseClockMinutes,
  resolveTimeZone,
  startOfLocalDay,
  startOfLocalDayOffset,
  weekdayKeyOf,
} from "./business-time.js";

const Z = (iso: string) => new Date(iso);

afterEach(() => {
  delete process.env.BUSINESS_TIME_ZONE;
  __resetBusinessTimeForTests();
});

describe("businessClock (Asia/Kolkata by default)", () => {
  it("defaults to Asia/Kolkata", () => {
    assert.equal(businessTimeZone(), "Asia/Kolkata");
    assert.equal(DEFAULT_BUSINESS_TIME_ZONE, "Asia/Kolkata");
  });

  it("local day boundary: 18:29:59Z is 23:59 Monday, 18:30:00Z is 00:00 Tuesday", () => {
    const before = businessClock(Z("2026-12-21T18:29:59.999Z"));
    assert.equal(before.ymd, "2026-12-21");
    assert.equal(before.weekdayKey, "mon");
    assert.equal(before.hhmm, "23:59");
    assert.equal(before.minuteOfDay, 1439);
    const after = businessClock(Z("2026-12-21T18:30:00.000Z"));
    assert.equal(after.ymd, "2026-12-22");
    assert.equal(after.weekdayKey, "tue");
    assert.equal(after.hhmm, "00:00");
    assert.equal(after.minuteOfDay, 0);
  });

  it("UTC date boundary does not move the local day: 23:59Z and 00:00Z are both Tuesday locally", () => {
    const a = businessClock(Z("2026-12-21T23:59:00Z"));
    const b = businessClock(Z("2026-12-22T00:00:00Z"));
    assert.equal(a.ymd, "2026-12-22");
    assert.equal(b.ymd, "2026-12-22");
    assert.equal(a.hhmm, "05:29");
    assert.equal(b.hhmm, "05:30");
    assert.equal(a.weekday, 2);
    assert.equal(b.weekday, 2);
  });

  it("offset is +05:30 and midnight reads 00, never 24", () => {
    const c = businessClock(Z("2026-12-21T18:30:00Z"));
    assert.equal(c.offsetMs, 330 * 60_000);
    assert.equal(c.hour, 0);
  });

  it("does not depend on the server's own zone (process TZ)", () => {
    const prev = process.env.TZ;
    try {
      process.env.TZ = "UTC";
      const utcServer = businessClock(Z("2026-12-21T20:00:00Z"));
      process.env.TZ = "Asia/Kolkata";
      __resetBusinessTimeForTests();
      const istServer = businessClock(Z("2026-12-21T20:00:00Z"));
      assert.deepEqual(utcServer, istServer);
      assert.equal(utcServer.hhmm, "01:30");
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  });

  it("honours a valid BUSINESS_TIME_ZONE and ignores an invalid one", () => {
    process.env.BUSINESS_TIME_ZONE = "UTC";
    assert.equal(businessTimeZone(), "UTC");
    assert.equal(businessClock(Z("2026-12-21T20:00:00Z"), businessTimeZone()).hhmm, "20:00");
    process.env.BUSINESS_TIME_ZONE = "Not/AZone";
    assert.equal(businessTimeZone(), "Asia/Kolkata");
    process.env.BUSINESS_TIME_ZONE = "+05:30";
    assert.equal(businessTimeZone(), "Asia/Kolkata");
  });

  it("resolveTimeZone takes a valid store/region zone, else the business zone", () => {
    assert.equal(resolveTimeZone("Asia/Dubai"), "Asia/Dubai");
    assert.equal(resolveTimeZone("IST"), isValidTimeZone("IST") ? "IST" : "Asia/Kolkata");
    assert.equal(resolveTimeZone(""), "Asia/Kolkata");
    assert.equal(resolveTimeZone(null), "Asia/Kolkata");
    assert.equal(resolveTimeZone("garbage zone"), "Asia/Kolkata");
  });

  it("another zone reads its own wall clock", () => {
    assert.equal(businessClock(Z("2026-12-21T20:00:00Z"), "Asia/Dubai").hhmm, "00:00");
    assert.equal(businessClock(Z("2026-12-21T20:00:00Z"), "Asia/Dubai").weekdayKey, "tue");
  });
});

describe("parseClockMinutes / weekdayKeyOf", () => {
  it("parses HH:MM, H:MM, HH:MM:SS and 24:00", () => {
    assert.equal(parseClockMinutes("00:00"), 0);
    assert.equal(parseClockMinutes("9:05"), 545);
    assert.equal(parseClockMinutes("18:00:00"), 1080);
    assert.equal(parseClockMinutes("23:59:59.5"), 1439);
    assert.equal(parseClockMinutes("24:00"), 1440);
  });
  it("rejects anything else", () => {
    for (const v of ["", "24:01", "25:00", "12:60", "noon", "12", null, undefined, "12:00 PM"]) {
      assert.equal(parseClockMinutes(v), null, String(v));
    }
  });
  it("weekday tokens", () => {
    assert.equal(weekdayKeyOf("MONDAY"), "mon");
    assert.equal(weekdayKeyOf("Tue"), "tue");
    assert.equal(weekdayKeyOf("sun"), "sun");
    assert.equal(weekdayKeyOf("funday"), null);
  });
});

describe("minuteInDailyWindow", () => {
  const incl = { endInclusive: true, overnight: "closed" as const };
  const excl = { endInclusive: false, overnight: "wrap" as const };
  it("same-day window, end inclusive", () => {
    assert.equal(minuteInDailyWindow(1079, 1080, 1320, incl), false);
    assert.equal(minuteInDailyWindow(1080, 1080, 1320, incl), true);
    assert.equal(minuteInDailyWindow(1320, 1080, 1320, incl), true);
    assert.equal(minuteInDailyWindow(1321, 1080, 1320, incl), false);
  });
  it("same-day window, end exclusive", () => {
    assert.equal(minuteInDailyWindow(1319, 1080, 1320, excl), true);
    assert.equal(minuteInDailyWindow(1320, 1080, 1320, excl), false);
  });
  it("midnight-crossing window: wrap opens both sides of midnight; closed never opens", () => {
    // 22:00–06:00
    for (const [m, open] of [[1319, false], [1320, true], [1439, true], [0, true], [359, true], [360, false], [720, false]] as const) {
      assert.equal(minuteInDailyWindow(m, 1320, 360, excl), open, `wrap ${m}`);
      assert.equal(minuteInDailyWindow(m, 1320, 360, incl), false, `closed ${m}`);
    }
  });
});

describe("next local transition", () => {
  it("counts to the exact local minute", () => {
    // 17:59:30 IST → 18:00 IST is 30 s away
    assert.equal(msUntilLocalMinute(Z("2026-12-21T12:29:30Z"), 1080), 30_000);
    // at exactly 18:00:00 the next 18:00 is a day away
    assert.equal(msUntilLocalMinute(Z("2026-12-21T12:30:00Z"), 1080), 86_400_000);
  });
  it("crosses local midnight", () => {
    // 23:59:00 IST → 00:00 IST
    assert.equal(msUntilLocalMinute(Z("2026-12-21T18:29:00Z"), 0), 60_000);
  });
  it("takes the soonest boundary and ignores duplicates", () => {
    const at = Z("2026-12-21T12:29:30Z"); // 17:59:30 IST
    assert.equal(msUntilNextLocalBoundary(at, [1320, 1080, 1080, 1441]), 30_000);
    assert.equal(msUntilNextLocalBoundary(at, []), null);
  });
});

describe("local day starts", () => {
  it("start of the local day is 18:30Z the day before", () => {
    assert.equal(startOfLocalDay(Z("2026-12-22T03:00:00Z")).toISOString(), "2026-12-21T18:30:00.000Z");
    assert.equal(startOfLocalDay(Z("2026-12-21T18:29:59Z")).toISOString(), "2026-12-20T18:30:00.000Z");
  });
  it("day offsets cross month and year ends", () => {
    const at = Z("2026-12-31T20:00:00Z"); // 01:30 IST, 1 Jan 2027
    assert.equal(startOfLocalDayOffset(at, 0).toISOString(), "2026-12-31T18:30:00.000Z");
    assert.equal(startOfLocalDayOffset(at, -6).toISOString(), "2026-12-25T18:30:00.000Z");
    assert.equal(startOfLocalDayOffset(at, 1).toISOString(), "2027-01-01T18:30:00.000Z");
  });
});
