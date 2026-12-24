"use client";

import Image from "next/image";
import { useEffect, useState } from "react";

const BRAND = "GatiMitra";
const SUBTITLE = "Control Dashboard";

function sleep(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * Writes the sidebar brand text, then wipes a highlight across it.
 * The logo stays static. Plays on first dashboard entry and again after a full page reload.
 */
export function BrandWriteWipe({
  textClassName,
  textHidden,
}: {
  textClassName: string;
  textHidden: boolean;
}) {
  const [brand, setBrand] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [wiping, setWiping] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setBrand(BRAND);
      setSubtitle(SUBTITLE);
      return;
    }

    async function play() {
      setBrand("");
      setSubtitle("");
      setWiping(false);
      for (let i = 1; i <= BRAND.length; i += 1) {
        if (cancelled) return;
        setBrand(BRAND.slice(0, i));
        await sleep(70);
      }
      for (let i = 1; i <= SUBTITLE.length; i += 1) {
        if (cancelled) return;
        setSubtitle(SUBTITLE.slice(0, i));
        await sleep(36);
      }
      if (cancelled) return;
      setWiping(true);
      await sleep(700);
      if (!cancelled) setWiping(false);
    }

    void play();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <span className="relative flex min-w-0 flex-1 items-center">
      <span
        className="brand-logo-frame flex size-10 shrink-0 items-center justify-center rounded-[12px]"
        style={{ background: "#121212" }}
      >
        <Image
          src="/onlylogo.png"
          alt="GatiMitra"
          width={32}
          height={32}
          className="brand-logo-image size-8 object-contain"
          priority
        />
      </span>
      <span className={textClassName} aria-hidden={textHidden}>
        <span className="relative flex min-w-0 flex-col overflow-hidden">
          <span className="relative block truncate text-[15px] font-semibold leading-tight tracking-wide text-white whitespace-nowrap">
            <span className="invisible">{BRAND}</span>
            <span className="absolute inset-0">{brand}</span>
          </span>
          <span className="relative mt-0.5 block truncate text-[10px] font-medium leading-tight tracking-[0.06em] uppercase text-slate-400 whitespace-nowrap">
            <span className="invisible">{SUBTITLE}</span>
            <span className="absolute inset-0">{subtitle}</span>
          </span>
          {wiping ? <span className="brand-wipe" aria-hidden /> : null}
        </span>
      </span>
    </span>
  );
}
