import { useEffect, useState } from 'react'
import { config } from '../config'
import { useT } from '../i18n'
import { formatDistance, formatDuration } from '../lib/format'
import { useLocation } from '../services/location'
import { isValidPoint, planRoute } from '../services/plan'
import { nav } from '../state/nav'
import { useResolvedTheme } from '../state/settings'
import { backToHospitalChoice, setPlan, startTrip, useTrips } from '../state/trip'
import { MapView } from '../components/MapView'
import { IconBack, IconClock, IconRoute, IconSignal } from '../components/Icons'
import { Banner, Button, IconButton, Spinner, Stat } from '../components/ui'

export function RoutePreview() {
  const t = useT()
  const theme = useResolvedTheme()
  const { active: trip } = useTrips()
  const { fix } = useLocation()
  const [failedAttempt, setFailedAttempt] = useState<number | null>(null)
  const [attempt, setAttempt] = useState(0)

  const from = fix ? { lat: fix.lat, lng: fix.lng } : isValidPoint(trip?.start) ? trip!.start : null
  const error = failedAttempt === attempt

  useEffect(() => {
    if (!trip || trip.state !== 'route_preview' || !trip.hospital || trip.route || !from) return
    let cancelled = false
    planRoute(from, trip.hospital)
      .then((plan) => {
        if (!cancelled) setPlan(plan.route, plan.signals, plan.signalsAvailable)
      })
      .catch(() => {
        if (!cancelled) setFailedAttempt(attempt)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip?.hospital?.id, trip?.route, from === null, attempt])

  if (!trip || trip.state !== 'route_preview' || !trip.hospital) return null
  const loading = !trip.route && !error && from !== null

  const goBack = () => {
    backToHospitalChoice()
    nav.back()
  }

  const start = () => {
    startTrip()
    nav.reset({ name: 'dashboard' })
    nav.push({ name: 'liveTrip' })
  }

  return (
    <div className="screen preview-screen">
      <div className="preview-map">
        <MapView
          theme={theme}
          center={from ?? trip.hospital.location ?? config.defaultCenter}
          route={trip.route}
          hospital={trip.hospital}
          signals={trip.signals}
          ambulance={from ? { position: from, heading: null } : null}
          fitToRoute
          bottomPadding={300}
        />
        <div className="map-top">
          <IconButton label={t('back')} onClick={goBack} className="on-map">
            <IconBack />
          </IconButton>
          <span className="map-title">{t('route_preview_title')}</span>
        </div>
      </div>

      <main className="sheet preview-sheet">
        <span className="eyebrow">{t('destination')}</span>
        <h1 className="sheet-title">{trip.hospital.name}</h1>
        {trip.hospital.address && <p className="muted small">{trip.hospital.address}</p>}

        {!from && <Banner tone="warn">{t('need_gps')}</Banner>}
        {loading && <Spinner label={t('finding_route')} />}
        {error && (
          <Banner tone="danger" action={<Button variant="ghost" onClick={() => setAttempt((n) => n + 1)}>{t('retry')}</Button>}>
            {t('route_failed')}
          </Banner>
        )}

        {trip.route && (
          <>
            <div className="stats-row">
              <Stat label={t('distance')} value={formatDistance(trip.route.distanceM)} />
              <Stat label={t('travel_time')} value={formatDuration(trip.route.durationS)} />
              <Stat label={t('signals_on_route')} value={trip.signalsAvailable === false ? '?' : trip.signals.length} />
            </div>
            <p className="muted small">
              <IconClock size={14} /> {t('traffic_na')} · <IconRoute size={14} /> {t('route_by', { provider: trip.route.provider })}
            </p>
            {trip.signalsAvailable === false && <Banner tone="warn">{t('signals_failed')}</Banner>}
            {trip.signals.length > 0 && (
              <ol className="signal-mini">
                {trip.signals.map((s) => (
                  <li key={s.id}>
                    <IconSignal size={16} />
                    <span>{s.name}</span>
                    <em>{formatDistance(s.distanceAlongM)}</em>
                  </li>
                ))}
              </ol>
            )}
            {trip.signalsAvailable && trip.signals.length === 0 && <p className="muted small">{t('signals_none')}</p>}
          </>
        )}

        <div className="preview-actions">
          <Button variant="ghost" onClick={goBack}>{t('change')}</Button>
          <Button variant="emergency" onClick={start} disabled={!trip.route || loading} className="grow">
            {t('start_trip')}
          </Button>
        </div>
      </main>
    </div>
  )
}
