"use client";

import { useState } from "react";
import { CelebrationCreateSheet } from "@/components/dashboard/CelebrationCreateSheet";

export default function CelebrationsPage() {
  const [open, setOpen] = useState(true);
  return (
    <div className="w-full max-w-full">
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-10 cursor-pointer items-center justify-center rounded-md bg-[#121212] px-4 text-sm font-semibold text-white hover:bg-black"
      >
        Add Festival Celebration
      </button>
      <CelebrationCreateSheet open={open} onClose={() => setOpen(false)} />
    </div>
  );
}
