'use client'

import EcomArcheHeader from './EcomArcheHeader'

/** Wraps ecom pages with the Ecom Arche header. The site footer comes from the root layout. */
export default function EcomArcheLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col bg-[#f1f5f9]">
      <EcomArcheHeader />
      <main className="flex-1 w-full">
        {children}
      </main>
    </div>
  )
}
