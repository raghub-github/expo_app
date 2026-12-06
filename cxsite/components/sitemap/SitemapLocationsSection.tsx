'use client'

import { useMemo, useState } from 'react'
import type { SitemapServicePoint } from '@/components/sitemap/types'

type Props = {
  points: SitemapServicePoint[]
  loading?: boolean
}

export default function SitemapLocationsSection({ points, loading = false }: Props) {
  const [query, setQuery] = useState('')

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = points.filter((point) => {
      if (!q) return true
      return (
        point.name.toLowerCase().includes(q) ||
        point.city.toLowerCase().includes(q) ||
        (point.address?.toLowerCase().includes(q) ?? false)
      )
    })
    const byCity = new Map<string, SitemapServicePoint[]>()
    for (const point of filtered) {
      const city = point.city.trim() || 'Other'
      const list = byCity.get(city) ?? []
      list.push(point)
      byCity.set(city, list)
    }
    return [...byCity.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [points, query])

  const visibleCount = groups.reduce((sum, [, list]) => sum + list.length, 0)
  const cityIcons = ['fa-utensils', 'fa-motorcycle', 'fa-box', 'fa-store', 'fa-city']

  return (
    <section className="w-full border-t border-[#e4eeeb] bg-white">
      <div className="px-4 py-10 sm:px-8 sm:py-12 lg:px-12">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl">
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#109d4c]">Directory</p>
            <h2 className="mt-1 text-2xl font-black text-[#142018] sm:text-3xl">Every live location</h2>
            <p className="mt-2 text-sm leading-relaxed text-[#5a6b66] sm:text-base">
              Browse the service points behind the route. Search a city or area to narrow the list.
            </p>
          </div>
          <label className="relative block w-full lg:w-80">
            <span className="sr-only">Search locations</span>
            <i className="fas fa-search pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-xs text-[#8aa099]" aria-hidden />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search city or area"
              className="w-full rounded-full border border-[#e2ece8] bg-[#f7fbf9] py-3 pl-10 pr-4 text-sm text-[#142018] outline-none focus:border-[#109d4c]"
            />
          </label>
        </div>

        {!loading ? (
          <p className="mt-5 text-xs font-semibold uppercase tracking-wide text-[#5a6b66]">
            {visibleCount} {visibleCount === 1 ? 'place' : 'places'}
            {groups.length > 0 ? ` · ${groups.length} ${groups.length === 1 ? 'city' : 'cities'}` : ''}
          </p>
        ) : null}

        {loading ? (
          <p className="py-16 text-center text-sm text-[#5a6b66]">Loading locations…</p>
        ) : visibleCount === 0 ? (
          <p className="py-16 text-center text-sm text-[#5a6b66]">
            {points.length === 0
              ? 'Location list will appear here once service points are available.'
              : 'No locations match that search.'}
          </p>
        ) : (
          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {groups.map(([city, list], index) => (
              <article key={city} className="flex h-full flex-col rounded-2xl border border-[#e3eee9] bg-[#f4faf7] p-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-black uppercase tracking-[0.12em] text-[#142018]">{city}</h3>
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#e7f7f1] text-[#109d4c]" aria-hidden>
                    <i className={`fas ${cityIcons[index % cityIcons.length]} text-xs`} />
                  </span>
                </div>
                <ul className="mt-3 flex flex-1 flex-col gap-2">
                  {list.map((point) => (
                    <li key={point.id} className="rounded-xl border border-[#e7f0ec] bg-white px-3 py-3">
                      <p className="flex items-start gap-2 text-sm font-bold text-[#142018]">
                        <i className="fas fa-location-dot mt-0.5 text-[11px] text-[#109d4c]" aria-hidden />
                        <span>{point.name}</span>
                      </p>
                      <p className="mt-1 pl-5 text-xs leading-relaxed text-[#5a6b66]">
                        {point.address || point.city}
                      </p>
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
