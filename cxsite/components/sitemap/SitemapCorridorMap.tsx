'use client'

import { useEffect, useId, useMemo, useRef } from 'react'
import type { SitemapServicePoint } from '@/components/sitemap/types'

const VIEW_W = 1280
const VIEW_H = 560
const PAD_X = 120
const PAD_Y = 110

type Hub = {
  key: string
  city: string
  lat: number
  lon: number
  count: number
  x: number
  y: number
}

function titleCity(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ')
  if (!cleaned) return 'Location'
  return cleaned.replace(/\b[\p{L}]/gu, (ch) => ch.toUpperCase())
}

function buildHubs(points: SitemapServicePoint[]): Hub[] {
  const groups = new Map<string, { city: string; lat: number; lon: number; count: number }>()
  for (const point of points) {
    if (!Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)) continue
    const key = (point.city || point.name || 'location').trim().toLowerCase()
    const current = groups.get(key)
    if (!current) {
      groups.set(key, {
        city: titleCity(point.city || point.name),
        lat: point.latitude,
        lon: point.longitude,
        count: 1,
      })
      continue
    }
    const next = current.count + 1
    current.lat = (current.lat * current.count + point.latitude) / next
    current.lon = (current.lon * current.count + point.longitude) / next
    current.count = next
  }

  const list = [...groups.entries()].map(([key, hub]) => ({ key, ...hub, x: 0, y: 0 }))
  if (list.length === 0) return []

  const lats = list.map((h) => h.lat)
  const lons = list.map((h) => h.lon)
  let minLat = Math.min(...lats)
  let maxLat = Math.max(...lats)
  let minLon = Math.min(...lons)
  let maxLon = Math.max(...lons)
  if (maxLat - minLat < 0.8) {
    minLat -= 0.4
    maxLat += 0.4
  }
  if (maxLon - minLon < 0.8) {
    minLon -= 0.4
    maxLon += 0.4
  }

  const ordered = [...list].sort((a, b) => a.lon - b.lon || a.lat - b.lat)
  return ordered.map((hub) => ({
    ...hub,
    x: PAD_X + ((hub.lon - minLon) / (maxLon - minLon)) * (VIEW_W - PAD_X * 2),
    y: PAD_Y + ((maxLat - hub.lat) / (maxLat - minLat)) * (VIEW_H - PAD_Y * 2),
  }))
}

type Segment = { d: string; ms: number }

/** Smooth curve that starts and ends on each city pin. */
function routeSegments(hubs: Hub[]): Segment[] {
  if (hubs.length < 2) return []
  const segments: Segment[] = []
  for (let i = 0; i < hubs.length - 1; i += 1) {
    const p0 = hubs[i - 1] ?? hubs[i]
    const p1 = hubs[i]
    const p2 = hubs[i + 1]
    const p3 = hubs[i + 2] ?? p2
    const c1x = p1.x + (p2.x - p0.x) / 6
    const c1y = p1.y + (p2.y - p0.y) / 6
    const c2x = p2.x - (p3.x - p1.x) / 6
    const c2y = p2.y - (p3.y - p1.y) / 6
    const d = `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
    const px = Math.hypot(p2.x - p1.x, p2.y - p1.y)
    const ms = Math.round(Math.min(1100, Math.max(680, px * 1.45)))
    segments.push({ d, ms })
  }
  return segments
}

export default function SitemapCorridorMap({
  points,
  loading = false,
}: {
  points: SitemapServicePoint[]
  loading?: boolean
}) {
  const reactId = useId().replace(/:/g, '')
  const lineRefs = useRef<Array<Array<SVGPathElement | null>>>([])
  const hubs = useMemo(() => buildHubs(points), [points])
  const segments = useMemo(() => routeSegments(hubs), [hubs])
  const arriveMs = useMemo(() => {
    const times = [0]
    for (const segment of segments) times.push(times[times.length - 1] + segment.ms)
    return times
  }, [segments])

  useEffect(() => {
    const timers: number[] = []
    let delay = 280
    segments.forEach((segment, index) => {
      const paths = (lineRefs.current[index] ?? []).filter((path): path is SVGPathElement => Boolean(path))
      if (paths.length === 0) return
      const length = paths[0].getTotalLength()
      for (const path of paths) {
        path.style.transition = 'none'
        path.style.strokeDasharray = `${length}`
        path.style.strokeDashoffset = `${length}`
      }
      const start = delay
      timers.push(
        window.setTimeout(() => {
          for (const path of paths) {
            path.style.transition = `stroke-dashoffset ${segment.ms}ms cubic-bezier(0.42, 0, 0.2, 1)`
            path.style.strokeDashoffset = '0'
          }
        }, start),
      )
      delay += segment.ms
    })
    return () => {
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [segments])

  return (
    <div className="relative w-full overflow-hidden border-y border-[#d7efe8] bg-[#f7fbfb]">
      <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role="img" aria-label="Live GatiMitra service cities" className="h-auto w-full">
        <defs>
          <pattern id={`gm-dots-${reactId}`} width="22" height="22" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="1.35" fill="#c5ddd8" />
          </pattern>
          <filter id={`gm-pin-${reactId}`} x="-40%" y="-20%" width="180%" height="180%">
            <feDropShadow dx="0" dy="2" stdDeviation="1.4" floodColor="#0f3d38" floodOpacity="0.25" />
          </filter>
        </defs>
        <rect width={VIEW_W} height={VIEW_H} fill={`url(#gm-dots-${reactId})`} />

        {segments.map((segment, index) => (
          <g key={`${segment.d}-${index}`}>
            <path
              ref={(el) => {
                if (!lineRefs.current[index]) lineRefs.current[index] = []
                lineRefs.current[index][0] = el
              }}
              d={segment.d}
              fill="none"
              stroke="#8fd9b0"
              strokeWidth="22"
              strokeLinecap="round"
            />
            <path
              ref={(el) => {
                if (!lineRefs.current[index]) lineRefs.current[index] = []
                lineRefs.current[index][1] = el
              }}
              d={segment.d}
              fill="none"
              stroke="#109d4c"
              strokeWidth="9"
              strokeLinecap="round"
            />
            <path
              ref={(el) => {
                if (!lineRefs.current[index]) lineRefs.current[index] = []
                lineRefs.current[index][2] = el
              }}
              d={segment.d}
              fill="none"
              stroke="#f0a04a"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          </g>
        ))}

        {hubs.map((hub, index) => (
          <g
            key={hub.key}
            className="gm-map-hub"
            style={{ animationDelay: `${(arriveMs[index] ?? 0) / 1000}s` }}
          >
            <circle cx={hub.x} cy={hub.y} r="58" fill="#dff4f8" fillOpacity="0.55" stroke="#7ec8d4" strokeDasharray="5 5" />
            <circle cx={hub.x} cy={hub.y} r="34" fill="none" stroke="#b7e3ea" />
            <circle cx={hub.x} cy={hub.y} r="8" fill="none" stroke="#109d4c" strokeWidth="2.5">
              <animate attributeName="r" values="8;58" dur="2.2s" repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.9;0" dur="2.2s" repeatCount="indefinite" />
            </circle>
            <circle cx={hub.x} cy={hub.y} r="8" fill="none" stroke="#109d4c" strokeWidth="2.5">
              <animate attributeName="r" values="8;58" dur="2.2s" begin="1.1s" repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.9;0" dur="2.2s" begin="1.1s" repeatCount="indefinite" />
            </circle>
            <g filter={`url(#gm-pin-${reactId})`} transform={`translate(${hub.x - 14} ${hub.y - 36})`}>
              <path d="M14 0C7.4 0 2 5.3 2 11.8 2 20.2 14 34 14 34s12-13.8 12-22.2C26 5.3 20.6 0 14 0z" fill="#14343a" />
              <circle cx="14" cy="12" r="4.2" fill="#f4fbfa" />
            </g>
            <text x={hub.x} y={hub.y + 72} textAnchor="middle" fill="#14343a" fontSize="20" fontWeight="800" fontFamily="Inter, system-ui, sans-serif">
              {hub.city}
            </text>
            {hub.count > 1 ? (
              <text x={hub.x} y={hub.y + 92} textAnchor="middle" fill="#1f8f86" fontSize="13" fontFamily="Inter, system-ui, sans-serif">
                {hub.count} points
              </text>
            ) : null}
          </g>
        ))}
      </svg>

      <div className="absolute bottom-4 left-4 inline-flex items-center gap-2 rounded-full border border-[#d5ebe6] bg-white/95 px-3 py-1.5 text-xs font-semibold text-[#24584f] shadow-sm sm:bottom-5 sm:left-8 sm:text-sm">
        <span className="flex items-center gap-1" aria-hidden>
          <span className="h-1.5 w-5 rounded-full bg-[#109d4c]" />
          <span className="h-1 w-5 rounded-full bg-[#f0a04a]" />
        </span>
        Connected cities
      </div>
      <div className="absolute right-4 top-4 inline-flex items-center gap-2 rounded-full border border-[#d5ebe6] bg-white/95 px-3 py-1.5 text-xs font-semibold text-[#24584f] shadow-sm sm:right-8 sm:top-5 sm:text-sm">
        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#e7f7f3] text-[#109d4c]" aria-hidden>
          <i className="fas fa-location-dot text-[10px]" />
        </span>
        {loading ? 'Loading service cities…' : `${hubs.length} ${hubs.length === 1 ? 'city' : 'cities'} live`}
      </div>

      <style jsx>{`
        .gm-map-hub {
          opacity: 0;
          transform-box: fill-box;
          transform-origin: center;
          animation: gm-hub-in 0.55s ease forwards;
        }
        @keyframes gm-hub-in {
          from {
            opacity: 0;
            transform: translateY(10px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }
      `}</style>
    </div>
  )
}
