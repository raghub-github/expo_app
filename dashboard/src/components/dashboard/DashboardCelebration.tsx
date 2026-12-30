"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAppPathname } from "@/hooks/useAppSearchParams";
import { CelebrationCrackers } from "@/components/onboarding/CelebrationCrackers";
import { CELEBRATION_CHANGED_EVENT } from "@/components/dashboard/CelebrationCreateSheet";

type CelebrationBanner = {
  message: string;
  bgColor: string;
  textColor: string;
  showCrackers: boolean;
  endsAt: string | null;
};

let rememberedBanner: CelebrationBanner | null = null;

function bannerEnded(banner: CelebrationBanner | null): boolean {
  if (!banner?.endsAt) return false;
  const endsAt = Date.parse(banner.endsAt);
  return !Number.isNaN(endsAt) && endsAt < Date.now();
}

/** The banner to show now and when to ask again (NaN: no scheduled change); null when the check failed. */
async function requestCelebration(): Promise<{ banner: CelebrationBanner | null; refreshAt: number } | null> {
  try {
    const res = await fetch("/api/dashboard/celebration", {
      credentials: "include",
      cache: "no-store",
    });
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      banner?: (CelebrationBanner & { message?: string }) | null;
      refreshAt?: string | null;
    } | null;
    if (!res.ok || !json || json.success === false) return null;

    const next = json.banner;
    const banner = !next?.message?.trim()
      ? null
      : {
          message: next.message.trim(),
          bgColor: next.bgColor || "#3ECF8E",
          textColor: next.textColor || "#FFFFFF",
          showCrackers: Boolean(next.showCrackers),
          endsAt: next.endsAt ?? null,
        };
    return { banner, refreshAt: json.refreshAt ? Date.parse(json.refreshAt) : Number.NaN };
  } catch {
    return null;
  }
}

/** After client-side navigation the banner shows at once from memory, then is re-checked. */
function initialBanner(): CelebrationBanner | null {
  return rememberedBanner && !bannerEnded(rememberedBanner) ? rememberedBanner : null;
}

export function DashboardCelebration() {
  const pathname = useAppPathname();
  const [banner, setBanner] = useState<CelebrationBanner | null>(initialBanner);
  const refreshTimer = useRef<number | null>(null);
  const bannerRef = useRef<CelebrationBanner | null>(banner);
  /** The scheduled refresh calls the latest load() through this ref (load cannot name itself). */
  const loadRef = useRef<() => Promise<void>>(() => Promise.resolve());

  const applyBanner = useCallback((next: CelebrationBanner | null) => {
    rememberedBanner = next;
    bannerRef.current = next;
    setBanner(next);
  }, []);

  const clearRefreshTimer = useCallback(() => {
    if (refreshTimer.current != null) {
      window.clearTimeout(refreshTimer.current);
      refreshTimer.current = null;
    }
  }, []);

  const load = useCallback(
    () =>
      requestCelebration().then((result) => {
        /* null: keep the last confirmed banner if this page's refresh fails. */
        if (!result) return;
        applyBanner(result.banner);
        clearRefreshTimer();
        if (!Number.isNaN(result.refreshAt)) {
          const delay = Math.max(result.refreshAt - Date.now() + 400, 250);
          refreshTimer.current = window.setTimeout(() => {
            void loadRef.current();
          }, delay);
        }
      }),
    [applyBanner, clearRefreshTimer],
  );

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    void load();
    const onChange = () => {
      void load();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener(CELEBRATION_CHANGED_EVENT, onChange);
    window.addEventListener("focus", onChange);
    document.addEventListener("visibilitychange", onVisible);
    const poll = window.setInterval(() => {
      void load();
    }, 15_000);
    const hideIfEnded = window.setInterval(() => {
      if (bannerEnded(bannerRef.current)) applyBanner(null);
    }, 1_000);
    return () => {
      window.removeEventListener(CELEBRATION_CHANGED_EVENT, onChange);
      window.removeEventListener("focus", onChange);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(poll);
      window.clearInterval(hideIfEnded);
      clearRefreshTimer();
    };
  }, [load, clearRefreshTimer, applyBanner]);

  useEffect(() => {
    void load();
  }, [pathname, load]);

  return (
    <>
      <CelebrationCrackers active={Boolean(banner?.showCrackers)} />
      {banner ? (
        <div
          className="w-full shrink-0 px-4 py-2.5 text-center text-[13px] font-semibold leading-[18px]"
          style={{ backgroundColor: banner.bgColor, color: banner.textColor }}
          role="status"
        >
          {banner.message}
        </div>
      ) : null}
    </>
  );
}
