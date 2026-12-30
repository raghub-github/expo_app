import { Suspense } from 'react';
import PrintingClient from './PrintingClient';

export default function PrintingPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-[50vh] flex flex-col items-center justify-center gap-2 bg-[#f8fafc] text-slate-500">
          <span className="text-sm">Loading printing…</span>
        </div>
      }
    >
      <PrintingClient />
    </Suspense>
  );
}
