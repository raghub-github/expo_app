/**
 * Merchant offer recurring schedule (applicable_on_days + applicable_time_start/end).
 *
 * The days and times are the store's local wall clock (Asia/Kolkata for Indian
 * stores), so they are read in the business time zone — not the server's zone,
 * which is UTC in production. valid_from / valid_till are absolute instants and
 * are checked elsewhere (the loaders' SQL), unchanged.
 *
 * Rules (the same four copies of timeEligible used before, now in one place):
 * - No days listed → every day. Otherwise the local weekday must be listed
 *   (first three letters, any case: "MONDAY", "Mon", "mon").
 * - The time window applies only when both start and end are set.
 *   Open from start to end inclusive, at minute resolution: 18:00–22:00 is open
 *   from 18:00:00 to 22:00:59.
 * - Start later than end is a window past midnight (owner decision U-25,
 *   2026-12-23): 22:00–02:00 is open from 22:00 until 02:00:59 the next
 *   morning, and belongs to the weekday on which it STARTS. A Monday-only
 *   22:00–02:00 offer applies on Monday 23:00 and on Tuesday 01:00 (Monday's
 *   window), not on Monday 01:00 (Sunday's window) nor Tuesday 23:00.
 *   (Before: such a window never opened.) Same-day windows are unchanged.
 * - A start or end that is not a clock time keeps the offer closed.
 */
import {
  businessClock,
  businessTimeZone,
  minuteInDailyWindow,
  msUntilNextLocalBoundary,
  parseClockMinutes,
  startOfLocalDay,
  weekdayKeyOf,
  type WeekdayKey,
  type DailyWindowRule,
} from "../../lib/business-time.js";
import type { MerchantOfferRow } from "./types.js";

export type MerchantOfferSchedule = Pick<MerchantOfferRow, "applicableOnDays" | "applicableTimeStart" | "applicableTimeEnd">;

export const MERCHANT_OFFER_WINDOW_RULE: DailyWindowRule = { endInclusive: true, overnight: "wrap" };

function hasDays(offer: MerchantOfferSchedule): boolean {
  return Array.isArray(offer.applicableOnDays) && offer.applicableOnDays.length > 0;
}

function hasWindow(offer: MerchantOfferSchedule): boolean {
  return Boolean(offer.applicableTimeStart && offer.applicableTimeEnd);
}

/** Is the offer's recurring schedule open at `now` (local business time)? */
export function merchantOfferScheduleOpen(
  offer: MerchantOfferSchedule,
  now: Date,
  timeZone: string = businessTimeZone(),
): boolean {
  if (!hasDays(offer) && !hasWindow(offer)) return true;
  const clock = businessClock(now, timeZone);
  // The weekday the schedule is judged on: today, except in the after-midnight
  // part of an overnight window, which belongs to the day it started.
  let day: WeekdayKey = clock.weekdayKey;
  if (hasWindow(offer)) {
    const start = parseClockMinutes(offer.applicableTimeStart);
    const end = parseClockMinutes(offer.applicableTimeEnd);
    if (start == null || end == null) return false;
    if (!minuteInDailyWindow(clock.minuteOfDay, start, end, MERCHANT_OFFER_WINDOW_RULE)) return false;
    if (start > end && clock.minuteOfDay < start) {
      day = businessClock(startOfLocalDay(now, timeZone).getTime() - 1, timeZone).weekdayKey;
    }
  }
  if (hasDays(offer)) {
    const allowed = new Set(offer.applicableOnDays!.map((d) => weekdayKeyOf(d)));
    if (!allowed.has(day)) return false;
  }
  return true;
}

/**
 * Milliseconds until any of these offers' schedules could next open or close
 * (window start, the minute after window end — the next morning for an
 * overnight window — and local midnight for day lists),
 * or null when none has a recurring schedule. Caches of anything priced from
 * these offers should not outlive this.
 */
export function msUntilMerchantOfferScheduleChange(
  offers: readonly MerchantOfferSchedule[],
  now: Date,
  timeZone: string = businessTimeZone(),
): number | null {
  const boundaries: number[] = [];
  for (const o of offers) {
    if (hasDays(o)) boundaries.push(0);
    if (hasWindow(o)) {
      const start = parseClockMinutes(o.applicableTimeStart);
      const end = parseClockMinutes(o.applicableTimeEnd);
      if (start != null) boundaries.push(start);
      if (end != null) boundaries.push(end + 1);
    }
  }
  if (boundaries.length === 0) return null;
  return msUntilNextLocalBoundary(now, boundaries, timeZone);
}
