import { Metadata } from 'next'
import { redirect } from 'next/navigation'
import Header from '@/components/layout/Header'
import LandingHero from '@/components/home/LandingHero'
import LandingFoodPromise from '@/components/home/LandingFoodPromise'
import LandingAppShowcase from '@/components/home/LandingAppShowcase'
import LocationFromUrlSync from '@/components/location-search/LocationFromUrlSync'
import { slugToTitle } from '@/lib/slug'
import { pageTitleSegment, fullPageTitle } from '@/lib/pageTitle'

type Props = { params: Promise<{ city: string; area: string }> }

/** App routes that must not be treated as a city name. */
const RESERVED_CITY_SLUGS = new Set(['api', 'brand', 'india'])

function isValidSlug(s: string): boolean {
  return typeof s === 'string' && s.length > 0 && /^[a-z0-9\-]+$/.test(s) && !RESERVED_CITY_SLUGS.has(s)
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { city, area } = await params
  if (!isValidSlug(city) || !isValidSlug(area)) {
    return { title: pageTitleSegment('Home') }
  }
  const cityDisplay = slugToTitle(city)
  const areaDisplay = slugToTitle(area)
  const segment = areaDisplay ? `${areaDisplay}, ${cityDisplay}` : cityDisplay
  const base = process.env.NEXT_PUBLIC_SITE_URL || ''
  const canonical = base ? `${base}/${city}/${area}` : undefined
  return {
    title: pageTitleSegment(segment),
    description: `Food delivery, rides, and local services in ${areaDisplay ? `${areaDisplay}, ` : ''}${cityDisplay}.`,
    ...(canonical && { alternates: { canonical } }),
    openGraph: { title: fullPageTitle(segment) },
  }
}

export default async function CityAreaPage({ params }: Props) {
  const { city, area } = await params

  if (!isValidSlug(city) || !isValidSlug(area)) {
    redirect('/')
  }

  return (
    <main className="landing-page-bg">
      <LocationFromUrlSync citySlug={city} areaSlug={area} />
      <Header />
      <LandingHero />
      <LandingFoodPromise />
      <LandingAppShowcase />
    </main>
  )
}
