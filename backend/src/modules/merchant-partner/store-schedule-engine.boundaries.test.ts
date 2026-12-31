/**
 * Store schedule time zone and slot boundaries (pure; the clock is mocked, nothing touches a
 * database). Stores run on IST: the engine converts the server clock (UTC in production) to the
 * store's day and minute, then applies half-open slots [start, end).
 */
import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { isWithinOperatingHours, nowInStoreTz } from "./store-schedule-engine.js";

afterEach(() => mock.timers.reset());

/** Store-local day and minute at a UTC instant, through the engine's own conversion. */
function localAt(utcIso: string): { dayOfWeek: number; minutesSinceMidnight: number } {
  mock.timers.enable({ apis: ["Date"], now: new Date(utcIso).getTime() });
  try {
    return nowInStoreTz();
  } finally {
    mock.timers.reset();
  }
}

const ALL_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
function hours(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const row: Record<string, unknown> = {
    same_for_all_days: true,
    is_24_hours: false,
    closed_days: [],
    monday_slot1_start: "10:00",
    monday_slot1_end: "23:00",
  };
  for (const d of ALL_DAYS) row[`${d}_open`] = true;
  return { ...row, ...extra };
}
const within = (row: Record<string, unknown>, utcIso: string) => {
  const { dayOfWeek, minutesSinceMidnight } = localAt(utcIso);
  return isWithinOperatingHours(row, dayOfWeek, minutesSinceMidnight);
};

test("server clock in UTC is read as IST (UTC+05:30), including the IST day", () => {
  // Thursday 31 Dec 2026, 10:30 UTC = 16:00 IST.
  assert.deepEqual(localAt("2026-12-31T10:30:00Z"), { dayOfWeek: 4, minutesSinceMidnight: 16 * 60 });
  // 18:30 UTC on Thursday is already 00:00 on Friday 1 Jan 2027 in IST.
  assert.deepEqual(localAt("2026-12-31T18:30:00Z"), { dayOfWeek: 5, minutesSinceMidnight: 0 });
});

test("a slot is judged on IST, not UTC", () => {
  // 10:30 UTC is inside a 10:00-11:00 slot only if the clock were (wrongly) read as UTC.
  assert.equal(within(hours({ monday_slot1_start: "10:00", monday_slot1_end: "11:00" }), "2026-12-31T10:30:00Z"), false);
  assert.equal(within(hours({ monday_slot1_start: "15:30", monday_slot1_end: "16:30" }), "2026-12-31T10:30:00Z"), true);
});

test("opening boundary: closed one second before the slot, open at exactly its start", () => {
  assert.equal(within(hours(), "2026-12-31T04:29:59Z"), false); // 09:59:59 IST
  assert.equal(within(hours(), "2026-12-31T04:30:00Z"), true); // 10:00:00 IST
});

test("closing boundary: open one second before the end, closed at exactly the end", () => {
  assert.equal(within(hours(), "2026-12-31T17:29:59Z"), true); // 22:59:59 IST
  assert.equal(within(hours(), "2026-12-31T17:30:00Z"), false); // 23:00:00 IST
});

test("mid-day break between two slots is closed; the second slot opens at its start", () => {
  const split = hours({ monday_slot1_end: "14:00", monday_slot2_start: "17:00", monday_slot2_end: "23:00" });
  assert.equal(within(split, "2026-12-31T08:29:59Z"), true); // 13:59:59 IST
  assert.equal(within(split, "2026-12-31T08:30:00Z"), false); // 14:00 IST
  assert.equal(within(split, "2026-12-31T11:29:59Z"), false); // 16:59:59 IST
  assert.equal(within(split, "2026-12-31T11:30:00Z"), true); // 17:00 IST
});

test("IST day boundary: a day marked closed is closed from 00:00 IST, whatever the UTC date", () => {
  const fridayClosed = hours({ closed_days: ["friday"], monday_slot1_start: "00:00", monday_slot1_end: "23:59" });
  assert.equal(within(fridayClosed, "2026-12-31T18:28:59Z"), true); // Thu 23:58:59 IST
  assert.equal(within(fridayClosed, "2026-12-31T18:29:00Z"), false); // Thu 23:59 IST: slot end is exclusive
  assert.equal(within(fridayClosed, "2026-12-31T18:30:00Z"), false); // Fri 00:00 IST (still Thu in UTC)
  const fridayOff = hours({ friday_open: false, monday_slot1_start: "00:00", monday_slot1_end: "23:59" });
  assert.equal(within(fridayOff, "2026-12-31T18:30:00Z"), false);
});

test("24-hour store is open at every boundary", () => {
  const allDay = hours({ is_24_hours: true });
  for (const t of ["2026-12-31T18:29:59Z", "2026-12-31T18:30:00Z", "2026-12-31T04:29:59Z", "2026-12-31T17:30:00Z"]) {
    assert.equal(within(allDay, t), true, t);
  }
});
