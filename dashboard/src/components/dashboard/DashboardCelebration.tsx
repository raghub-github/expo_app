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

export function DashboardCelebration() {
  const pathname = useAppPathname();
  const [banner, setBanner] = useState<CelebrationBanner | null>(null);
  const refreshTimer = useRef<number | null>(null);
  const bannerRef = useRef<CelebrationBanner | null>(null);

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

  const load = useCallback(async () => {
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
      if (!res.ok || !json || json.success === false) return;

      const next = json.banner;
      if (!next?.message?.trim()) {
        applyBanner(null);
      } else {
        applyBanner({
          message: next.message.trim(),
          bgColor: next.bgColor || "#3ECF8E",
          textColor: next.textColor || "#FFFFFF",
          showCrackers: Boolean(next.showCrackers),
          endsAt: next.endsAt ?? null,
        });
      }

      clearRefreshTimer();
      const refreshAt = json.refreshAt ? Date.parse(json.refreshAt) : Number.NaN;
      if (!Number.isNaN(refreshAt)) {
        const delay = Math.max(refreshAt - Date.now() + 400, 250);
        refreshTimer.current = window.setTimeout(() => {
          void load();
        }, delay);
      }
    } catch {
      /* Keep the last confirmed banner if this page's refresh fails. */
    }
  }, [applyBanner, clearRefreshTimer]);

  useEffect(() => {
    if (rememberedBanner && !bannerEnded(rememberedBanner)) {
      bannerRef.current = rememberedBanner;
      setBanner(rememberedBanner);
    }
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
