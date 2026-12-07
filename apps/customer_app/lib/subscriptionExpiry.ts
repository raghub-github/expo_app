type SubscriptionLike = {
  expiresAt?: unknown;
  expires_at?: unknown;
  startsAt?: unknown;
  starts_at?: unknown;
  billingCycle?: unknown;
  billing_cycle?: unknown;
} | null | undefined;

function parseTimestamp(value: unknown): Date | null {
  if (value == null) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === "string") {
    const raw = value.trim();
    if (!raw || raw === "null" || raw === "undefined") return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function addBillingPeriod(start: Date, cycle: string): Date {
  const end = new Date(start);
  const normalized = cycle.trim().toLowerCase();
  if (normalized === "weekly") {
    end.setDate(end.getDate() + 7);
  } else if (normalized === "yearly") {
    end.setFullYear(end.getFullYear() + 1);
  } else {
    end.setMonth(end.getMonth() + 1);
  }
  return end;
}

export function toIsoTimestampString(value: unknown): string {
  const d = parseTimestamp(value);
  return d ? d.toISOString() : "";
}

/** Resolve subscription expiry from API payload (camel or snake case). */
export function resolveSubscriptionExpiryIso(subscription: SubscriptionLike): string | null {
  if (!subscription) return null;

  const direct = parseTimestamp(subscription.expiresAt ?? subscription.expires_at);
  if (direct) return direct.toISOString();

  const starts = parseTimestamp(subscription.startsAt ?? subscription.starts_at);
  const cycle = String(subscription.billingCycle ?? subscription.billing_cycle ?? "monthly");
  if (starts) {
    return addBillingPeriod(starts, cycle).toISOString();
  }

  return null;
}

export function formatSubscriptionExpiryLabel(iso: string | null | undefined): string | null {
  if (!iso?.trim()) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Profile membership row: real expiry date when active, "Expired" when lapsed. */
export function formatMembershipExpiryRow(
  iso: string | null | undefined,
  now: Date = new Date(),
  expired = false
): { primary: string; secondary: string | null; expired: boolean } | null {
  const expiry = iso?.trim() ? new Date(iso) : null;
  const expiryOk = expiry != null && !Number.isNaN(expiry.getTime());
  const date = expiryOk
    ? expiry.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
    : null;

  if (expired || (expiryOk && expiry.getTime() <= now.getTime())) {
    return { primary: "Expired", secondary: null, expired: true };
  }
  if (!expiryOk) return null;

  const ms = expiry.getTime() - now.getTime();
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);

  const secondary =
    days > 1 ? `${days} days left` : days === 1 ? "1 day left" : hours > 0 ? `${hours}h ${mins}m left` : `${mins}m left`;

  return { primary: date ?? "Active", secondary, expired: false };
}

/** Compact live countdown plus short expiry date for the profile membership row. */
export function formatSubscriptionExpiryClock(
  iso: string | null | undefined,
  now: Date = new Date()
): { time: string; date: string; expired: boolean } | null {
  if (!iso?.trim()) return null;
  const expiry = new Date(iso);
  if (Number.isNaN(expiry.getTime())) return null;

  const date = expiry.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  const ms = expiry.getTime() - now.getTime();
  if (ms <= 0) return { time: "Expired", date, expired: true };

  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  const time =
    days > 0
      ? `${days}d ${hours}h`
      : hours > 0
        ? `${hours}h ${String(mins).padStart(2, "0")}m`
        : `${mins}m ${String(secs).padStart(2, "0")}s`;

  return { time, date, expired: false };
}

/** Daily-updated countdown for membership banners (e.g. "Expires in 5 days"). */
export function formatSubscriptionExpiryCountdown(
  iso: string | null | undefined,
  now: Date = new Date()
): string | null {
  if (!iso?.trim()) return null;
  const expiry = new Date(iso);
  if (Number.isNaN(expiry.getTime())) return null;

  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);

  const ms = expiry.getTime() - now.getTime();
  if (ms <= 0) return "Expired";

  const days = Math.ceil((expiry.getTime() - endOfToday.getTime()) / (24 * 60 * 60 * 1000));
  if (days <= 0) return "Expires today";
  if (days === 1) return "Expires tomorrow";
  return `Expires in ${days} days`;
}
