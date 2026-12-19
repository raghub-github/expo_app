"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

/**
 * Dev compiles can answer the first visit to a real dashboard route with 404,
 * then serve 200 once the page module is ready. Retry that path once.
 */
export function RetryKnownRoute() {
  const pathname = usePathname() || "";
  const router = useRouter();
  const [showMissing, setShowMissing] = useState(false);

  useEffect(() => {
    const known = pathname.startsWith("/dashboard/") || pathname.startsWith("/order/");
    if (!known) {
      setShowMissing(true);
      return;
    }
    const key = `gm-route-retry:${pathname}`;
    try {
      if (sessionStorage.getItem(key) === "1") {
        setShowMissing(true);
        return;
      }
      sessionStorage.setItem(key, "1");
    } catch {
      setShowMissing(true);
      return;
    }
    router.replace(pathname);
  }, [pathname, router]);

  if (!showMissing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#E6F6F5] px-4">
        <p className="text-sm font-medium text-gray-700">Opening page…</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[#E6F6F5] px-4">
      <h1 className="text-2xl font-semibold text-gray-900">Page not found</h1>
      <p className="text-sm text-gray-600">The page you requested does not exist.</p>
      <Link
        href="/dashboard"
        className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700"
      >
        Go to dashboard
      </Link>
    </div>
  );
}
