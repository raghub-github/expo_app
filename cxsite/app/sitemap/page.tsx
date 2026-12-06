import SitemapLogoHeader from '@/components/sitemap/SitemapLogoHeader'
import SitemapCoverage from '@/components/sitemap/SitemapCoverage'
import { pageTitleSegment } from '@/lib/pageTitle'

export const metadata = {
  title: pageTitleSegment('Sitemap'),
  description: 'Wherever the line reaches, GatiMitra delivers food, rides, and parcels across every live city.',
}

export default function SitemapPage() {
  return (
    <div className="min-h-screen bg-[#f4f7f5]">
      <SitemapLogoHeader />

      <main className="w-full pb-0">
        <div className="px-4 pb-8 pt-10 sm:px-8 sm:pt-14 lg:px-12 lg:pb-10">
          <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-[#109d4c]">Coverage</p>
          <h1 className="mt-4 max-w-5xl text-4xl font-black leading-[1.05] tracking-tight text-[#142018] sm:text-5xl lg:text-6xl">
            Wherever the line reaches, GatiMitra delivers.
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-relaxed text-[#5a6b66] sm:text-lg">
            Food, rides, and parcels follow the cities on this map. The route draws itself through every place that is live today.
          </p>
          <ul className="mt-8 flex flex-wrap gap-3">
            <li className="inline-flex items-center gap-2 rounded-full border border-[#d7efe4] bg-white px-4 py-2 text-sm font-semibold text-[#24584f]">
              <i className="fas fa-utensils text-[#109d4c]" aria-hidden />
              Food delivery
            </li>
            <li className="inline-flex items-center gap-2 rounded-full border border-[#d7efe4] bg-white px-4 py-2 text-sm font-semibold text-[#24584f]">
              <i className="fas fa-motorcycle text-[#109d4c]" aria-hidden />
              Rides
            </li>
            <li className="inline-flex items-center gap-2 rounded-full border border-[#d7efe4] bg-white px-4 py-2 text-sm font-semibold text-[#24584f]">
              <i className="fas fa-box text-[#109d4c]" aria-hidden />
              Parcels
            </li>
          </ul>
        </div>

        <SitemapCoverage />
      </main>

    </div>
  )
}
