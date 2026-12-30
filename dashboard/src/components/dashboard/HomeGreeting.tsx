"use client";

import { useSyncExternalStore } from "react";
import { useAuth } from "@/providers/AuthProvider";
import { HEADER_IDENTITY_CACHE_KEY } from "@/lib/dashboard-auth-client-state";
import { loraDisplay } from "@/lib/fonts/tickets-fonts";
import {
  formatHomeDate,
  greetingForHour,
  resolveHomeDisplayName,
} from "@/lib/home-greeting";

function readCachedFullName(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(HEADER_IDENTITY_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { fullName?: string | null };
    return typeof parsed.fullName === "string" ? parsed.fullName : null;
  } catch {
    return null;
  }
}

/** Another tab signing in or out rewrites the cached identity; follow it. */
function subscribeIdentityCache(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

/**
 * One shared clock for every greeting on the page: ticks every 30 s while something is
 * subscribed, stops when nothing is. The server renders without a time (null) and the first
 * client render fills it in, so the markup hydrates without a mismatch.
 */
let clockNow: Date | null = null;
let clockTimer: number | null = null;
const clockListeners = new Set<() => void>();

function subscribeClock(onChange: () => void) {
  clockListeners.add(onChange);
  if (clockTimer == null) {
    clockNow = new Date();
    clockTimer = window.setInterval(() => {
      clockNow = new Date();
      for (const listener of clockListeners) listener();
    }, 30_000);
  }
  return () => {
    clockListeners.delete(onChange);
    if (clockListeners.size === 0 && clockTimer != null) {
      window.clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

const readClock = () => clockNow;
const readNothingOnServer = () => null;

function stringFromUnknown(value: unknown): string | null {
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  return null;
}

/**
 * Home dashboard greeting — date, time-of-day hello, first name, and overview line.
 * Clock updates every minute so morning / afternoon / evening stay current.
 */
export function HomeGreeting() {
  const { systemUser, user } = useAuth();
  const now = useSyncExternalStore(subscribeClock, readClock, readNothingOnServer);
  const cachedFullName = useSyncExternalStore(subscribeIdentityCache, readCachedFullName, readNothingOnServer);

  const metadata = (user as { user_metadata?: Record<string, unknown> } | null)?.user_metadata;
  const fullName =
    systemUser?.fullName ||
    cachedFullName ||
    stringFromUnknown(metadata?.full_name) ||
    stringFromUnknown(metadata?.name) ||
    null;
  const displayName = resolveHomeDisplayName({
    fullName,
    email: systemUser?.email ?? user?.email ?? null,
  });

  const dateLabel = now ? formatHomeDate(now) : "\u00a0";
  const greeting = now ? greetingForHour(now.getHours()) : "Hello";
  const heading = displayName ? `${greeting}, ${displayName}` : greeting;

  return (
    <div className={`${loraDisplay.className} shrink-0 px-1`}>
      <p className="text-[13px] font-medium text-[#121212]/45" suppressHydrationWarning>
        {dateLabel}
      </p>
      <h1
        className="mt-1 whitespace-nowrap text-[1.45rem] font-bold leading-tight tracking-tight text-[#121212] sm:text-[1.6rem]"
        suppressHydrationWarning
      >
        {heading}
      </h1>
      <p className="mt-1 whitespace-nowrap text-[13px] leading-snug text-[#121212]/55 sm:text-sm">
        Operational Excellence – Connecting Every Corner of India.
      </p>
    </div>
  );
}
