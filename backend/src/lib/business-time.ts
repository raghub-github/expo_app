/**
 * Business local time: the wall clock that recurring schedules are written in.
 *
 * Absolute moments (valid_from, valid_till, starts_at, ends_at, created_at) are
 * stored and compared in UTC. Recurring rules ("Mon–Fri", "18:00–22:00", night
 * charge, surge slots) are written in the store's local time, so they must be
 * read in that time zone — never in the server's own zone (production runs in
 * UTC) and never with a hardcoded offset.
 *
 * The time zone is Asia/Kolkata unless a valid IANA name is set in
 * BUSINESS_TIME_ZONE. Callers that know a store or region zone pass it in.
 */

export const DEFAULT_BUSINESS_TIME_ZONE = "Asia/Kolkata";

export const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number];

const MINUTES_PER_DAY = 1440;
const MS_PER_MINUTE = 60_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** An IANA zone name ("Asia/Kolkata", "UTC"). Raw offsets ("+05:30") are refused on purpose. */
export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== "string" || timeZone.trim() === "") return false;
  if (/^[+-]|:/.test(timeZone.trim())) return false;
  try {
    formatterFor(timeZone.trim());
    return true;
  } catch {
    return false;
  }
}

let envZoneRaw: string | undefined;
let envZoneResolved = DEFAULT_BUSINESS_TIME_ZONE;
let warnedInvalidEnvZone = false;

/** BUSINESS_TIME_ZONE when it is a valid IANA zone, otherwise Asia/Kolkata. */
export function businessTimeZone(): string {
  const raw = process.env.BUSINESS_TIME_ZONE;
  if (raw === envZoneRaw) return envZoneResolved;
  envZoneRaw = raw;
  const v = raw?.trim();
  if (v && isValidTimeZone(v)) {
    envZoneResolved = v;
  } else {
    envZoneResolved = DEFAULT_BUSINESS_TIME_ZONE;
    if (v && !warnedInvalidEnvZone) {
      warnedInvalidEnvZone = true;
      console.warn("[business-time] BUSINESS_TIME_ZONE is not a valid IANA zone; using", DEFAULT_BUSINESS_TIME_ZONE);
    }
  }
  return envZoneResolved;
}

/** A zone from data (store/region row) when valid, otherwise the business zone. */
export function resolveTimeZone(candidate?: string | null): string {
  const v = typeof candidate === "string" ? candidate.trim() : "";
  return v && isValidTimeZone(v) ? v : businessTimeZone();
}

export type BusinessClock = {
  timeZone: string;
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  /** 0 = Sunday … 6 = Saturday, in the local zone. */
  weekday: number;
  weekdayKey: WeekdayKey;
  hour: number;
  minute: number;
  second: number;
  /** hour * 60 + minute */
  minuteOfDay: number;
  /** YYYY-MM-DD */
  ymd: string;
  /** HH:MM */
  hhmm: string;
  /** local wall time minus UTC, in ms (+19 800 000 for Asia/Kolkata) */
  offsetMs: number;
};

const WEEKDAY_BY_SHORT: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// Pricing evaluates many offers against one `now`; keep the last few answers.
const clockCache = new Map<string, BusinessClock>();
const CLOCK_CACHE_MAX = 64;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** The local calendar and wall clock at `at` in `timeZone`. */
export function businessClock(at: Date | number = Date.now(), timeZone: string = businessTimeZone()): BusinessClock {
  const ms = typeof at === "number" ? at : at.getTime();
  if (!Number.isFinite(ms)) throw new RangeError("businessClock: invalid date");
  const key = `${timeZone}|${ms}`;
  const cached = clockCache.get(key);
  if (cached) return cached;

  let year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0, weekday = 0;
  for (const p of formatterFor(timeZone).formatToParts(ms)) {
    switch (p.type) {
      case "year": year = Number(p.value); break;
      case "month": month = Number(p.value); break;
      case "day": day = Number(p.value); break;
      case "hour": hour = Number(p.value) % 24; break;
      case "minute": minute = Number(p.value); break;
      case "second": second = Number(p.value); break;
      case "weekday": weekday = WEEKDAY_BY_SHORT[p.value] ?? 0; break;
    }
  }
  const wholeSecondMs = ms - (((ms % 1000) + 1000) % 1000);
  const offsetMs = Date.UTC(year, month - 1, day, hour, minute, second) - wholeSecondMs;
  const clock: BusinessClock = {
    timeZone,
    year,
    month,
    day,
    weekday,
    weekdayKey: WEEKDAY_KEYS[weekday]!,
    hour,
    minute,
    second,
    minuteOfDay: hour * 60 + minute,
    ymd: `${year}-${pad2(month)}-${pad2(day)}`,
    hhmm: `${pad2(hour)}:${pad2(minute)}`,
    offsetMs,
  };
  if (clockCache.size >= CLOCK_CACHE_MAX) {
    const oldest = clockCache.keys().next();
    if (!oldest.done) clockCache.delete(oldest.value);
  }
  clockCache.set(key, clock);
  return clock;
}

/**
 * "HH:MM" or "HH:MM:SS" (also "H:MM") → minutes since local midnight.
 * "24:00" → 1440. Anything else → null.
 */
export function parseClockMinutes(value: unknown): number | null {
  if (value == null) return null;
  const m = String(value).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59) return null;
  if (h === 24 && min === 0) return MINUTES_PER_DAY;
  if (h > 23) return null;
  return h * 60 + min;
}

/** First three letters, lower-cased: "MONDAY" / "Mon" / "mon" → "mon". Unknown → null. */
export function weekdayKeyOf(value: unknown): WeekdayKey | null {
  const k = String(value ?? "").trim().toLowerCase().slice(0, 3);
  return (WEEKDAY_KEYS as readonly string[]).includes(k) ? (k as WeekdayKey) : null;
}

export type DailyWindowRule = {
  /** Is the end minute itself inside the window? */
  endInclusive: boolean;
  /**
   * start > end: "wrap" = the window runs past midnight (22:00–06:00);
   * "closed" = never open (rules that have never supported overnight windows).
   */
  overnight: "wrap" | "closed";
};

/** Is `minuteOfDay` inside the daily window [start, end] / [start, end)? */
export function minuteInDailyWindow(minuteOfDay: number, start: number, end: number, rule: DailyWindowRule): boolean {
  if (start <= end) {
    if (minuteOfDay < start) return false;
    return rule.endInclusive ? minuteOfDay <= end : minuteOfDay < end;
  }
  if (rule.overnight === "closed") return false;
  return minuteOfDay >= start || (rule.endInclusive ? minuteOfDay <= end : minuteOfDay < end);
}

/**
 * Milliseconds from `at` until the local clock next reads `targetMinuteOfDay`
 * (00 seconds). Always > 0: a target equal to the current minute is a day away.
 * Exact for zones without daylight saving (Asia/Kolkata); elsewhere it never
 * overshoots by more than the DST shift, and callers cap their caches anyway.
 */
export function msUntilLocalMinute(
  at: Date | number,
  targetMinuteOfDay: number,
  timeZone: string = businessTimeZone(),
): number {
  const ms = typeof at === "number" ? at : at.getTime();
  const c = businessClock(ms, timeZone);
  const target = ((Math.floor(targetMinuteOfDay) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  let minutes = (target - c.minuteOfDay + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  if (minutes === 0) minutes = MINUTES_PER_DAY;
  const intoMinute = c.second * 1000 + (((ms % 1000) + 1000) % 1000);
  return minutes * MS_PER_MINUTE - intoMinute;
}

/** The soonest of several local minute boundaries, or null when there are none. */
export function msUntilNextLocalBoundary(
  at: Date | number,
  minutesOfDay: Iterable<number>,
  timeZone: string = businessTimeZone(),
): number | null {
  let best: number | null = null;
  const seen = new Set<number>();
  for (const m of minutesOfDay) {
    if (!Number.isFinite(m)) continue;
    const norm = ((Math.floor(m) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    if (seen.has(norm)) continue;
    seen.add(norm);
    const d = msUntilLocalMinute(at, norm, timeZone);
    if (best == null || d < best) best = d;
  }
  return best;
}

/** The UTC instant of local midnight starting the local day that contains `at`. */
export function startOfLocalDay(at: Date | number, timeZone: string = businessTimeZone()): Date {
  const c = businessClock(at, timeZone);
  const guess = Date.UTC(c.year, c.month - 1, c.day) - c.offsetMs;
  // Re-read the offset at the guess so a DST change during the day is honoured.
  const offsetAtGuess = businessClock(guess, timeZone).offsetMs;
  return new Date(Date.UTC(c.year, c.month - 1, c.day) - offsetAtGuess);
}

/** Local midnight `days` calendar days after the local day containing `at`. */
export function startOfLocalDayOffset(at: Date | number, days: number, timeZone: string = businessTimeZone()): Date {
  const c = businessClock(at, timeZone);
  const wall = Date.UTC(c.year, c.month - 1, c.day + days);
  const guess = wall - c.offsetMs;
  const offsetAtGuess = businessClock(guess, timeZone).offsetMs;
  return new Date(wall - offsetAtGuess);
}

export function __resetBusinessTimeForTests(): void {
  clockCache.clear();
  envZoneRaw = undefined;
  envZoneResolved = DEFAULT_BUSINESS_TIME_ZONE;
  warnedInvalidEnvZone = false;
}
