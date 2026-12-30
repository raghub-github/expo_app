"use client";

import { useEffect, useState } from "react";

export function useMerchantDocVerificationModes(): Record<string, string> {
  const [modes, setModes] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    fetch("/api/onboarding/verification-modes", { credentials: "include" })
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && d?.modes && typeof d.modes === "object") {
          setModes(d.modes as Record<string, string>);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return modes;
}
