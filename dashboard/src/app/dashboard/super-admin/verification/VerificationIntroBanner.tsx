import type { ReactNode } from "react";
import { ShieldCheck } from "lucide-react";

export function VerificationIntroBanner({ children }: { children: ReactNode }) {
  return (
    <div className="flex w-full items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950">
      <ShieldCheck className="h-4 w-4 shrink-0 text-amber-700" />
      <p className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-[13px] font-medium leading-5">
        {children}
      </p>
    </div>
  );
}
