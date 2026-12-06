'use client'

import { useEffect, useRef, useState } from 'react'
import SitemapCorridorMap from '@/components/sitemap/SitemapCorridorMap'
import SitemapLocationsSection from '@/components/sitemap/SitemapLocationsSection'
import type { SitemapServicePoint } from '@/components/sitemap/types'

function pointsSignature(list: SitemapServicePoint[]): string {
  return list
    .map((point) => `${point.id}|${point.name}|${point.city}|${point.latitude}|${point.longitude}|${point.address ?? ''}`)
    .join('\n')
}

export default function SitemapCoverage() {
  const [points, setPoints] = useState<SitemapServicePoint[]>([])
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const signatureRef = useRef('')

  useEffect(() => {
    let cancelled = false

    const load = async (initial: boolean) => {
      if (initial) {
        setLoading(true)
        setFetchError(null)
      }
      try {
        const res = await fetch('/api/locations/service-points', {
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        })
        if (!res.ok) throw new Error('Failed to load locations')
        const data = (await res.json()) as SitemapServicePoint[]
        const next = Array.isArray(data) ? data : []
        const signature = pointsSignature(next)
        if (!cancelled && signature !== signatureRef.current) {
          signatureRef.current = signature
          setPoints(next)
        }
        if (!cancelled) setFetchError(null)
      } catch {
        if (!cancelled && initial) {
          setPoints([])
          signatureRef.current = ''
          setFetchError('Could not load service locations right now.')
        }
      } finally {
        if (!cancelled && initial) setLoading(false)
      }
    }

    void load(true)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(false)
    }, 2500)
    const onFocus = () => void load(false)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load(false)
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  return (
    <div className="mt-8 w-full">
      <SitemapCorridorMap points={points} loading={loading} />
      {fetchError ? <p className="mt-3 text-center text-xs text-amber-700">{fetchError}</p> : null}
      <SitemapLocationsSection points={points} loading={loading} />
    </div>
  )
}
