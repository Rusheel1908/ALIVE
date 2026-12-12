import { useEffect, useRef, useState } from 'react'
import { config } from '../config'
import { useT } from '../i18n'
import { formatDistance } from '../lib/format'
import { haversine, type LatLng } from '../lib/geo'
import { load, save } from '../lib/storage'
import { useLocation } from '../services/location'
import { nearbyHospitals, reverseGeocode, searchPlaces } from '../services/mapData'
import { isValidPoint, planRoute } from '../services/plan'
import { useAuth } from '../state/auth'
import { nav } from '../state/nav'
import { useResolvedTheme } from '../state/settings'
import { changeRoute, discardDraft, selectHospital, setStart, useTrips } from '../state/trip'
import type { Place } from '../types'
import { MapView } from '../components/MapView'
import { IconBack, IconClose, IconHospital, IconPin, IconSearch } from '../components/Icons'
import { Banner, Button, IconButton, Spinner } from '../components/ui'

export function ChooseHospital({ mode }: { mode: 'new' | 'change' }) {
  const t = useT()
  const theme = useResolvedTheme()
  const { driver } = useAuth()
  const { active } = useTrips()
  const { fix } = useLocation()
  const here: LatLng | null = fix ? { lat: fix.lat, lng: fix.lng } : isValidPoint(active?.start) ? active!.start : null
  const recentKey = `recentHospitals.${driver?.driverId}`

  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Place[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState(false)
  const [nearby, setNearby] = useState<Place[] | null>(null)
  const [nearbyError, setNearbyError] = useState(false)
  const [pin, setPin] = useState<Place | null>(null)
  const [pinLoading, setPinLoading] = useState(false)
  const [applying, setApplying] = useState(false)
  const [applyError, setApplyError] = useState(false)
  const recent = load<Place[]>(recentKey, [])
  const nearbyFor = useRef<LatLng | null>(null)

  // Keep the trip's starting point at the driver's current position.
  useEffect(() => {
    if (mode === 'new' && fix) setStart({ lat: fix.lat, lng: fix.lng })
  }, [mode, fix])

  const loadNearby = (p: LatLng) => {
    nearbyFor.current = p
    setNearbyError(false)
    setNearby(null)
    nearbyHospitals(p)
      .then(setNearby)
      .catch(() => setNearbyError(true))
  }

  useEffect(() => {
    if (here && (!nearbyFor.current || haversine(nearbyFor.current, here) > 1500)) loadNearby(here)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here?.lat, here?.lng])

  // Search as the driver types (debounced, to respect the search service's limits).
  useEffect(() => {
    const q = query.trim()
    if (q.length < 3) {
      setResults(null)
      return
    }
    setSearching(true)
    setSearchError(false)
    const id = setTimeout(() => {
      searchPlaces(q, here ?? config.defaultCenter)
        .then(setResults)
        .catch(() => setSearchError(true))
        .finally(() => setSearching(false))
    }, 700)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  const pickOnMap = async (p: LatLng) => {
    setPinLoading(true)
    setPin({ id: 'pin', name: '…', location: p })
    try {
      const place = await reverseGeocode(p)
      setPin({ ...place, distanceM: here ? haversine(here, p) : undefined })
    } catch {
      setPin({ id: `pin-${p.lat.toFixed(5)},${p.lng.toFixed(5)}`, name: t('selected_location'), location: p })
    } finally {
      setPinLoading(false)
    }
  }

  const choose = async (place: Place) => {
    save(recentKey, [place, ...recent.filter((r) => r.id !== place.id)].slice(0, 5))
    if (mode === 'new') {
      selectHospital(place)
      nav.push({ name: 'routePreview' })
      return
    }
    // Changing hospital during a live trip: plan the new route here, then return to the trip.
    if (!here) return
    setApplying(true)
    setApplyError(false)
    try {
      const plan = await planRoute(here, place)
      changeRoute(place, plan.route, plan.signals, plan.signalsAvailable, 'hospital_changed')
      nav.back()
    } catch {
      setApplyError(true)
    } finally {
      setApplying(false)
    }
  }

  const goBack = () => {
    if (mode === 'new') discardDraft()
    nav.back()
  }

  const list = (items: Place[]) => (
    <ul className="place-list">
      {items.map((p) => (
        <li key={p.id}>
          <button onClick={() => choose(p)} disabled={applying}>
            <IconHospital />
            <span>
              <strong>{p.name}</strong>
              {p.address && <small>{p.address}</small>}
            </span>
            {here && <em>{formatDistance(haversine(here, p.location))}</em>}
          </button>
        </li>
      ))}
    </ul>
  )

  return (
    <div className="screen choose-screen">
      <div className="choose-map">
        <MapView theme={theme} center={here ?? config.defaultCenter} zoom={14} ambulance={here ? { position: here, heading: null } : null} pin={pin?.location ?? null} onMapClick={pickOnMap} />
        <div className="map-search">
          <IconButton label={t('back')} onClick={goBack} className="on-map">
            <IconBack />
          </IconButton>
          <div className="search-input floating">
            <IconSearch size={18} />
            <input className="input" placeholder={t('search_hospital')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('search_hospital')} />
            {query && (
              <button className="clear" aria-label={t('clear')} onClick={() => setQuery('')}>
                <IconClose size={18} />
              </button>
            )}
          </div>
        </div>
      </div>

      <main className="sheet">
        <h1 className="sheet-title">{mode === 'new' ? t('choose_hospital_title') : t('change_hospital_title')}</h1>
        <p className="muted small">
          <IconPin size={14} /> {here ? t('from_current_location') : t('need_gps')}
        </p>
        {applying && <Spinner label={t('finding_route')} />}
        {applyError && <Banner tone="danger">{t('route_failed')}</Banner>}

        {pin && (
          <div className="pin-card">
            <span>
              <small className="eyebrow">{t('pick_on_map')}</small>
              <strong>{pinLoading ? '…' : pin.name}</strong>
              {pin.address && <small>{pin.address}</small>}
            </span>
            <div className="row">
              <Button variant="ghost" onClick={() => setPin(null)}>{t('cancel')}</Button>
              <Button onClick={() => choose(pin)} disabled={pinLoading || applying}>{t('use_this_place')}</Button>
            </div>
          </div>
        )}

        {query.trim().length >= 3 ? (
          <section>
            <h2 className="section-title">{t('search_results')}</h2>
            {searching && <Spinner label={t('searching')} />}
            {searchError && <Banner tone="danger">{t('search_failed')}</Banner>}
            {results && results.length === 0 && !searching && <p className="muted">{t('no_results')}</p>}
            {results && list(results)}
          </section>
        ) : (
          <>
            {recent.length > 0 && (
              <section>
                <h2 className="section-title">{t('recent')}</h2>
                {list(recent)}
              </section>
            )}
            <section>
              <h2 className="section-title">{t('nearby_hospitals')}</h2>
              {!here && <p className="muted">{t('need_gps')}</p>}
              {here && !nearby && !nearbyError && <Spinner label={t('loading_nearby')} />}
              {nearbyError && (
                <Banner tone="warn" action={<Button variant="ghost" onClick={() => here && loadNearby(here)}>{t('retry')}</Button>}>
                  {t('nearby_failed')}
                </Banner>
              )}
              {nearby && nearby.length === 0 && <p className="muted">{t('no_results')}</p>}
              {nearby && list(nearby.slice(0, 12))}
            </section>
            <p className="muted small center-text">{t('pick_on_map_hint')}</p>
          </>
        )}
      </main>
    </div>
  )
}
